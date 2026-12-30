import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { INFRA_ROOT } from '../alchemy-cli.ts';
import { recordedRelease } from '../promotion.ts';
import { cloudflareAccount } from './cloudflare-account.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const DEADLINE = 120_000;

let account: ReturnType<typeof cloudflareAccount>;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
	account = cloudflareAccount();
	const home = await tempDir('state-store-');
	env = { PATH: process.env.PATH, HOME: home, ALCHEMY_HOME: home, ...account.env };
});
afterEach(() => account.stop());
afterAll(removeTempDirs);

async function gate(): Promise<string> {
	const child = Bun.spawn([process.execPath, path.join(INFRA_ROOT, 'promotion.ts')], {
		env: { ...env, COMMIT: 'main' },
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [stdout] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited
	]);
	return stdout;
}

const CHECKED_THE_COMMIT = 'The commit must be a SHA';

describe('the check of a promotion', () => {
	it(
		'finds a first deploy in an account without a state store, and keeps the store it made',
		async () => {
			expect(await gate()).toContain(CHECKED_THE_COMMIT);
			expect(await recordedRelease(env, 'prod')).toBeUndefined();
			const { writes, secrets } = account;
			const made = { writes: [...writes], secrets: secrets() };
			expect(made.secrets).toHaveLength(2);
			expect(await gate()).toContain(CHECKED_THE_COMMIT);
			expect({ writes, secrets: secrets() }).toEqual(made);
		},
		DEADLINE
	);

	it(
		'stops and changes nothing when the account cannot be read',
		async () => {
			account.refuse();
			const output = await gate();
			expect(output).toContain('::error::');
			expect(output).not.toContain(CHECKED_THE_COMMIT);
			expect(account.writes).toEqual([]);
		},
		DEADLINE
	);
});
