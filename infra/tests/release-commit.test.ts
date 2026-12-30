import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { ALCHEMY_CLI, ENTRY_ENV, STATE_READ_ENV, stateJson } from '../alchemy-cli.ts';
import { STACK_NAME } from '../product.ts';
import { liveRelease } from '../promotion.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

setDefaultTimeout(180_000);
afterAll(removeTempDirs);

const STACK = fileURLToPath(import.meta.resolve('./release-commit-stack.ts'));
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((digit) => digit.repeat(40)) as [
	string,
	string,
	string,
	string
];

/** The real order of the stack on local state, where `failing` names the step that breaks. */
async function project() {
	const cwd = await tempDir('release-commit-');
	const step = path.join(cwd, 'step');
	await writeFile(step, '#!/bin/sh\ntest "$1" != "$FAILING"\n');
	const bun = path.join(cwd, 'bun');
	await writeFile(
		bun,
		`#!/bin/sh\ncase "$1" in\n*/prepare.ts) exec "${step}" Prepare ;;\n*/after-push.ts) exec "${step}" AfterPush ;;\nesac\nexec "${process.execPath}" "$@"\n`
	);
	await Promise.all([step, bun].map((file) => chmod(file, 0o755)));
	const alchemy = async (args: readonly string[], env: Record<string, string> = {}) => {
		const child = Bun.spawn([...ALCHEMY_CLI, ...args], {
			cwd,
			env: {
				...ENTRY_ENV,
				PATH: `${cwd}:${process.env.PATH}`,
				HOME: cwd,
				ALCHEMY_STATE_PASSPHRASE: 'stand-in',
				STAND_IN_STEP: step,
				WORKERS_SUBDOMAIN: 'zone',
				CONVEX_PROJECT_ID: '7',
				DEPLOY_RUN_KEY_NAME: 'key',
				DEPLOY_RUN_KEY_EXPIRES_AT: '1',
				...env
			},
			stdout: 'pipe',
			stderr: 'pipe'
		});
		const [stdout, exit] = await Promise.all([new Response(child.stdout).text(), child.exited]);
		return { stdout, exit };
	};
	return {
		deploy: async (sha: string, failing = '') =>
			(
				await alchemy(['deploy', STACK, '--stage', 'prod', '--yes'], {
					DEPLOY_SHA: sha,
					FAILING: failing
				})
			).exit,
		live: async () => {
			const args = ['state', 'read', '--recursive', '--config', STACK, `${STACK_NAME}/prod`];
			const { stdout } = await alchemy(args, { DEPLOY_SHA: A, ...STATE_READ_ENV });
			return liveRelease(stateJson('prod', stdout), 'prod', { backend: 'cloud' });
		}
	};
}

it.concurrent('names the live functions after an update that stops behind the push', async () => {
	const { deploy, live } = await project();
	expect(await deploy(A)).toBe(0);
	expect(await live()).toEqual({ web: A, functions: A });
	expect(await deploy(B, 'Functions')).toBe(1);
	expect(await live()).toEqual({ web: A, functions: A });
	expect(await deploy(C, 'AfterPush')).toBe(1);
	expect(await live()).toEqual({ web: A, functions: C });
	expect(await deploy(D, 'Functions')).toBe(1);
	expect(await live()).toEqual({ web: A, functions: C });
	expect(await deploy(D)).toBe(0);
	expect(await live()).toEqual({ web: D, functions: D });
});

it.concurrent('names no live release before the first deploy succeeds', async () => {
	const { deploy, live } = await project();
	expect(await deploy(A, 'Functions')).toBe(1);
	expect(await live()).toBeUndefined();
	expect(await deploy(B)).toBe(0);
	expect(await live()).toEqual({ web: B, functions: B });
});
