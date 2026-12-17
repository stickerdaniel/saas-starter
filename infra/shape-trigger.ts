import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

export const SHAPE_PACKAGES = [
	'@sveltejs/kit',
	'vite',
	'@sentry/sveltekit',
	'@varlock/vite-integration',
	'@varlock/cloudflare-integration'
] as const;

export const SHAPE_PATHS = [
	'infra/package.json',
	'infra/bun.lock',
	'infra/patches/',
	'infra/alchemy.run.ts',
	'infra/app.ts',
	'infra/sequence.ts',
	'infra/web-build.ts',
	'.github/workflows/deploy.yml',
	'.github/workflows/deploy-stage.yml'
] as const;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export function resolvedVersion(lock: string, name: string): string | undefined {
	const pattern = new RegExp(`^ {4}"${escape(name)}": \\["${escape(name)}@([^"]+)"`, 'm');
	return pattern.exec(lock)?.[1];
}

export interface Change {
	readonly baseLock: string;
	readonly headLock: string;
	readonly changedPaths: readonly string[];
}

export function shapeReasons({ baseLock, headLock, changedPaths }: Change): string[] {
	const packages = SHAPE_PACKAGES.flatMap((name) => {
		const [before, after] = [resolvedVersion(baseLock, name), resolvedVersion(headLock, name)];
		return before === after ? [] : [`${name} ${before ?? 'absent'} -> ${after ?? 'absent'}`];
	});
	const paths = changedPaths.filter((changed) =>
		SHAPE_PATHS.some((path) => (path.endsWith('/') ? changed.startsWith(path) : changed === path))
	);
	return [...packages, ...paths];
}

function git(args: readonly string[]): string {
	return execFileSync('git', [...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

const lockAt = (commit: string) => {
	try {
		return git(['show', `${commit}:bun.lock`]);
	} catch {
		return '';
	}
};

if (import.meta.main) {
	const { values } = parseArgs({
		args: process.argv.slice(2),
		options: { base: { type: 'string' }, head: { type: 'string' } },
		strict: true
	});
	if (!values.base || !values.head) throw new Error('--base and --head are required.');
	const base = git(['merge-base', values.base, values.head]).trim();
	const reasons = shapeReasons({
		baseLock: lockAt(base),
		headLock: lockAt(values.head),
		changedPaths: git(['diff', '--no-renames', '--name-only', base, values.head])
			.split('\n')
			.filter(Boolean)
	});
	for (const reason of reasons) console.error(`Production shape: ${reason}`);
	if (reasons.length === 0) console.error('Production shape: no relevant change; skipped.');
	console.log(`deploy=${reasons.length > 0}`);
}
