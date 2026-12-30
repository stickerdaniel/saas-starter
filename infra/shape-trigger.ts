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
	'infra/alchemy-cli.ts',
	'infra/app.ts',
	'infra/sequence.ts',
	'infra/web-build.ts',
	'.github/workflows/deploy.yml',
	'.github/workflows/deploy-stage.yml'
] as const;

export const SELFHOST_PACKAGES = [...SHAPE_PACKAGES, '@sveltejs/adapter-node'] as const;

export const SELFHOST_PATHS = [
	'infra/',
	...SHAPE_PATHS,
	'docker/',
	'.github/actions/deploy-stage/',
	'.github/workflows/selfhost-rehearsal.yml',
	'apps/web/vite.config.ts',
	'apps/web/scripts/'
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

const reasons =
	(packageNames: readonly string[], pathList: readonly string[]) =>
	({ baseLock, headLock, changedPaths }: Change): string[] => {
		const packages = packageNames.flatMap((name) => {
			const [before, after] = [resolvedVersion(baseLock, name), resolvedVersion(headLock, name)];
			return before === after ? [] : [`${name} ${before ?? 'absent'} -> ${after ?? 'absent'}`];
		});
		const paths = changedPaths.filter((changed) =>
			pathList.some((path) => (path.endsWith('/') ? changed.startsWith(path) : changed === path))
		);
		return [...packages, ...paths];
	};

export const shapeReasons = reasons(SHAPE_PACKAGES, SHAPE_PATHS);

export const selfhostReasons = reasons(SELFHOST_PACKAGES, SELFHOST_PATHS);

const JOBS = {
	shape: ['Production shape', shapeReasons],
	selfhost: ['Self-hosted web', selfhostReasons]
} as const;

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
		options: {
			base: { type: 'string' },
			head: { type: 'string' },
			jobs: { type: 'string', default: 'shape' }
		},
		strict: true
	});
	if (!values.base || !values.head) throw new Error('--base and --head are required.');
	if (values.jobs !== 'shape' && values.jobs !== 'selfhost')
		throw new Error('--jobs must be shape or selfhost.');
	const [job, select] = JOBS[values.jobs];
	const base = git(['merge-base', values.base, values.head]).trim();
	const found = select({
		baseLock: lockAt(base),
		headLock: lockAt(values.head),
		changedPaths: git(['diff', '--no-renames', '--name-only', base, values.head])
			.split('\n')
			.filter(Boolean)
	});
	for (const reason of found) console.error(`${job}: ${reason}`);
	if (found.length === 0) console.error(`${job}: no relevant change; skipped.`);
	console.log(`deploy=${found.length > 0}`);
}
