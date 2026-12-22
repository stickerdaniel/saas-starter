#!/usr/bin/env bun
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { withCheckoutLock } from './checkout-lock';
import { generateAuthoredContent } from './generate-authored-content';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

export const CONFECT_GENERATED_DIR = 'confect/_generated';
export const CONVEX_DIR = 'convex';
const OUTPUT_DIRS = [CONFECT_GENERATED_DIR, CONVEX_DIR];
const CLI_ENTRY = 'node_modules/@confect/cli/bin/confect.mjs';

export type Codegen = (root: string) => Promise<void> | void;

export type CodegenResult = {
	added: readonly string[];
	changed: readonly string[];
	removed: readonly string[];
};

export type Push = (root: string, signal: AbortSignal) => Promise<void>;

export type GenerateOptions = {
	codegen?: Codegen;
	generateContent?: () => void;
	signal?: AbortSignal;
	onWait?: () => void;
};

export class CodegenError extends Error {
	override name = 'CodegenError';
}

export function bunExecutable(): string {
	return process.versions.bun ? process.execPath : 'bun';
}

export const confectCodegen = (root: string): Promise<void> =>
	new Promise((resolve, reject) => {
		const child = spawn(bunExecutable(), [path.join(root, CLI_ENTRY), 'codegen'], {
			cwd: root,
			env: { ...process.env, CAPABILITY_PROFILE: 'local' },
			stdio: ['ignore', 'pipe', 'pipe']
		});
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
		child.once('error', reject);
		child.once('close', (status, signal) => {
			if (status === 0) resolve();
			else
				reject(
					new CodegenError(`confect codegen exited with ${status ?? signal}:\n${stdout}${stderr}`)
				);
		});
	});

function outputHashes(root: string): ReadonlyMap<string, string> {
	const hashes = new Map<string, string>();
	for (const directory of OUTPUT_DIRS) {
		const absolute = path.join(root, directory);
		if (!existsSync(absolute)) continue;
		for (const entry of readdirSync(absolute, { recursive: true, withFileTypes: true })) {
			if (!entry.isFile()) continue;
			const file = path.join(entry.parentPath, entry.name);
			hashes.set(
				path.relative(root, file).split(path.sep).join('/'),
				createHash('sha256').update(readFileSync(file)).digest('hex')
			);
		}
	}
	return hashes;
}

export async function regenerate(
	root: string,
	options: GenerateOptions & { push?: Push } = {}
): Promise<CodegenResult> {
	(options.generateContent ?? generateAuthoredContent)();
	const before = outputHashes(root);
	await (options.codegen ?? confectCodegen)(root);
	if (options.push && options.signal) await options.push(root, options.signal);
	const after = outputHashes(root);
	const files = [...new Set([...before.keys(), ...after.keys()])].sort();
	return {
		added: files.filter((file) => !before.has(file)),
		changed: files.filter(
			(file) => before.has(file) && after.has(file) && before.get(file) !== after.get(file)
		),
		removed: files.filter((file) => !after.has(file))
	};
}

export function confectPreflight(
	root: string,
	options: GenerateOptions = {}
): Promise<CodegenResult> {
	return withCheckoutLock(root, () => regenerate(root, options), {
		signal: options.signal,
		onWait: options.onWait
	});
}

async function main(): Promise<void> {
	const result = await confectPreflight(PROJECT_ROOT, {
		onWait: () => console.log('[confect] Waiting for the checkout lock.')
	});
	const changes = result.added.length + result.changed.length + result.removed.length;
	console.log(
		changes === 0
			? '[confect] Generated files are up to date.'
			: `[confect] ${result.added.length} added, ${result.changed.length} changed, ${result.removed.length} removed.`
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}
