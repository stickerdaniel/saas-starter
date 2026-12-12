import { existsSync, readFileSync } from 'fs';
import path from 'path';
import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { withSvelteKitSyncLock } from '../../apps/web/scripts/svelte-kit-sync-lock';
import { REPO_ROOT } from './paths';
import { runCommand } from './process';
import { fail, printHeader } from './report';
import { commandLine, type CheckRun } from './run';

/** Printed while another process syncs this checkout; the guard test waits for it. */
export const SVELTE_KIT_SYNC_WAIT_MESSAGE =
	'Waiting for another SvelteKit sync of this checkout to finish...';

/**
 * Refuse a varlock install that bun.lock does not resolve. The SvelteKit sync step loads the
 * Vite config, whose varlock plugin rewrites the tracked `src/varlock-env.d.ts`, and postinstall
 * rewrites it and `src/lib/confect/convex-env.d.ts` the same way. Their bytes follow the varlock
 * version: 1.24.0 swapped the `// @ts-nocheck` and `/* eslint-disable *\/` header lines. CI
 * installs from bun.lock, so typings a stale install wrote fail its source identity check.
 * A project whose lockfile has no varlock entry has nothing to compare.
 */
function assertVarlockMatchesLockfile(): void {
	const lockfile = path.join(REPO_ROOT, 'bun.lock');
	if (!existsSync(lockfile)) return;
	const locked = /^\s*"varlock": \["varlock@([^"]+)"/m.exec(readFileSync(lockfile, 'utf8'))?.[1];
	if (!locked) return;
	const manifest = path.join(REPO_ROOT, 'node_modules', 'varlock', 'package.json');
	const installed = existsSync(manifest)
		? (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }).version
		: undefined;
	if (installed === locked) return;
	fail(
		`node_modules has ${typeof installed === 'string' ? `varlock ${installed}` : 'no varlock'}, but bun.lock resolves varlock ${locked}.`,
		'  varlock writes the tracked env typings with the installed version, and CI regenerates\n' +
			'  them from bun.lock. Run `bun install --frozen-lockfile`, then retry.'
	);
}

/**
 * SvelteKit sync always runs, because lint and types both need it. Another run's sync of
 * this checkout can delete files this one is listing, so they take turns.
 */
export async function syncSvelteKit<O extends Owner>(run: CheckRun<O>): Promise<void> {
	assertVarlockMatchesLockfile();
	printHeader(run.step++, 'SvelteKit sync');
	await withSvelteKitSyncLock(
		REPO_ROOT,
		() => runCommand(...commandLine(run.layout, run.layout.tasks['svelte-kit sync'])),
		() => console.log(SVELTE_KIT_SYNC_WAIT_MESSAGE)
	);
	run.ledger.ran('svelte-kit sync');
	console.log('\n');
}
