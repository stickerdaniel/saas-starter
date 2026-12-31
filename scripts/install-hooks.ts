/**
 * Points Git at the committed hooks in `.husky/_`. `bun install` and `bun run dev`
 * run this file; `HUSKY=0` skips it. A project that the CLI created gets its repository after the
 * install, so the install alone leaves it without hooks.
 *
 * All worktrees of a clone share `core.hooksPath`, and `bun install` on a branch that still has
 * husky sets it to `.husky/_`. The hooks stay at that path, so both kinds of branch agree on it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const HOOKS = '.husky/_';

if (process.env.HUSKY !== '0' && existsSync('.git')) {
	const current = spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
		encoding: 'utf8'
	});
	if (current.stdout?.trim() !== HOOKS) {
		const { status } = spawnSync('git', ['config', '--local', 'core.hooksPath', HOOKS], {
			stdio: 'inherit'
		});
		if (status !== 0) {
			console.error(`Could not set core.hooksPath to ${HOOKS}. Run "bun install" again.`);
			process.exit(1);
		}
	}
}
