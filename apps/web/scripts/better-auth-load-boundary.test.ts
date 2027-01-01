import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { required } from '@repo/tooling/src/required.ts';

const BACKEND_ROOT = path.dirname(
	fileURLToPath(import.meta.resolve('@repo/backend/testing/package.json'))
);
const BETTER_AUTH = /node_modules\/(?:better-auth|@better-auth\/(?:passkey|oauth-provider))\//u;

const isDeployedModule = (directory: string, file: string) =>
	file.endsWith('.ts') &&
	!file.startsWith('_generated') &&
	path.basename(file).split('.').length === 2 &&
	path.basename(file) !== 'schema.ts' &&
	!/^(['"])use node\1/u.test(readFileSync(path.join(directory, file), 'utf8'));

/** The modules whose static imports reach Better Auth in the bundle Convex deploys. */
async function modulesLoadingBetterAuth(directory: string): Promise<string[]> {
	const outbase = path.join(BACKEND_ROOT, directory);
	const entryPoints = readdirSync(outbase, { recursive: true, encoding: 'utf8' })
		.filter((file) => isDeployedModule(outbase, file))
		.map((file) => path.join(outbase, file));
	const { metafile } = await build({
		absWorkingDir: BACKEND_ROOT,
		entryPoints,
		outbase,
		outdir: 'out',
		write: false,
		metafile: true,
		bundle: true,
		splitting: true,
		treeShaking: true,
		minifySyntax: true,
		format: 'esm',
		platform: 'browser',
		target: 'esnext',
		conditions: ['convex', 'module'],
		define: { 'process.env.NODE_ENV': '"production"' },
		external: ['async_hooks', 'crypto', 'node:*'],
		logLevel: 'error'
	});
	const loads = (output: string, seen: Set<string>): boolean => {
		if (seen.has(output)) return false;
		seen.add(output);
		const { inputs, imports } = required(metafile.outputs[output], output);
		return (
			Object.keys(inputs).some((input) => BETTER_AUTH.test(input)) ||
			imports.some(
				({ kind, external, path: chunk }) =>
					kind === 'import-statement' && !external && loads(chunk, seen)
			)
		);
	};
	const modules = Object.entries(metafile.outputs).filter(([, { entryPoint }]) =>
		entryPoint?.startsWith(`${directory}/`)
	);
	expect(modules).toHaveLength(entryPoints.length);
	return modules
		.filter(([output]) => loads(output, new Set()))
		.map(([output]) => output.replace(/^out\//u, '').replace(/\.js$/u, ''))
		.sort();
}

describe('Convex evaluates a module and its imports again on every call', () => {
	it('loads Better Auth only in the modules that build it', async () => {
		expect(
			await modulesLoadingBetterAuth('convex'),
			'Read a user through packages/backend/confect/authComponent.ts, and give a function that calls createAuth a group of its own, as password.impl.ts does. Remove a module from this list once it stops loading Better Auth.'
		).toEqual([
			'admin/mutations',
			'auth',
			'http',
			'localDev',
			'oauth/metadata',
			'organizations/mutations',
			'password',
			'previewDev'
		]);
	});

	it('keeps Better Auth out of the component that every sign-in check calls', async () => {
		expect(
			await modulesLoadingBetterAuth('convex-components/betterAuth'),
			'Build adapter.ts from tableRules.ts, never from createAuthOptions.'
		).toEqual([]);
	});
});
