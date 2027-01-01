// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const DEPLOYED_URL = 'https://happy-otter-123.convex.cloud';

// The ledger lies below the working directory at import, so the checkout is set before that.
const { checkout } = await vi.hoisted(async () => {
	const { mkdtempSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const path = await import('node:path');
	const checkout = mkdtempSync(path.join(tmpdir(), 'e2e-killed-run-'));
	vi.spyOn(process, 'cwd').mockReturnValue(checkout);
	return { checkout };
});

const backend = vi.hoisted(() => ({
	local: true,
	branch: 'main',
	accounts: new Map<string, Set<string>>(),
	refusal: undefined as string | undefined
}));

vi.mock('varlock/auto-load', () => ({}));
vi.mock('../e2e/utils/site-url', () => ({ resolveSiteUrl: () => 'https://preview.example.com' }));
vi.mock('../e2e/utils/convex-url', () => ({
	waitForConvexUrl: async () => backendUrl(),
	resolveConvexUrl: () => backendUrl(),
	usesLocalTestBackend: () => backend.local
}));
vi.mock('../e2e/utils/backend-readiness', () => ({
	waitForBackendReady: vi.fn(),
	waitForLocalDeploy: vi.fn()
}));
vi.mock('../e2e/utils/preview-bypass', () => ({ getPreviewBypass: () => ({ headers: {} }) }));
vi.mock('@repo/backend/scripts/test-backend-exit.ts', () => ({
	describeTestServerLog: () => 'Server log: .convex/.test-server.log. Its last lines:\nthe cause',
	watchTestBackendExit: () => () => {}
}));
vi.mock('convex/browser', () => ({
	ConvexHttpClient: class {
		readonly accounts: Set<string>;
		constructor(url: string) {
			this.accounts = accountsAt(url);
		}
		async mutation(reference: FunctionReference<'mutation'>, args: { email?: string }) {
			return getFunctionName(reference) === 'tests:getAuthUserIdByEmail'
				? { userId: this.accounts.has(args.email!) ? args.email : null }
				: [];
		}
		async action(_reference: FunctionReference<'action'>, args: { email: string }) {
			this.accounts.delete(args.email);
		}
		async query(_reference: FunctionReference<'query'>, args: { userEmails: string[] }) {
			if (backend.refusal) throw new Error(backend.refusal);
			return { users: args.userEmails.filter((email) => this.accounts.has(email)) };
		}
	}
}));

import {
	computeLocalConvexStateId,
	TEST_STATE_SUFFIX
} from '@repo/backend/scripts/local-convex-env.ts';
import globalSetup from '../e2e/global-setup';
import { ownTestEmail } from '../e2e/utils/owned-test-data';

const EMAIL = 'killed@e2e.example.com';
const STILL_GOING = 'Another E2E run is still going';

/** Each branch has a local test backend of its own. */
const localUrl = (branch: string) => `http://${branch}.localhost:4320`;
const backendUrl = () => (backend.local ? localUrl(backend.branch) : DEPLOYED_URL);
const accountsAt = (url: string) => {
	if (!backend.accounts.has(url)) backend.accounts.set(url, new Set());
	return backend.accounts.get(url)!;
};

const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, stdio: 'ignore' });
function switchBranch(branch: string) {
	git('checkout', '-q', '-B', branch);
	backend.branch = branch;
}

const localState = () =>
	path.join(checkout, '.convex', computeLocalConvexStateId(checkout, TEST_STATE_SUFFIX));
const ledgers = () =>
	globSync(['e2e/.auth/owned/*', '.convex/*/owned/*'], { cwd: checkout })
		.map((ledger) => path.join(checkout, ledger))
		.sort();

/** Starts a run in this process, which stays alive until `endRuns`. */
async function start(target: 'local' | 'deployed'): Promise<string> {
	backend.local = target === 'local';
	await globalSetup();
	return process.env.E2E_OWNERSHIP_LEDGER!;
}

/** A run whose first worker created an account. */
async function runWithAccount(target: 'local' | 'deployed'): Promise<string> {
	const ledger = await start(target);
	vi.stubEnv('TEST_WORKER_INDEX', '0');
	ownTestEmail(EMAIL, 'userEmails');
	accountsAt(backendUrl()).add(EMAIL);
	return ledger;
}

/** Lets the system answer that no process of an earlier run exists any more. */
function endRuns() {
	vi.spyOn(process, 'kill').mockImplementation(() => {
		throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
	});
}

/** A run that created an account and was killed before its teardown. */
async function killedRun(target: 'local' | 'deployed'): Promise<string> {
	const ledger = await runWithAccount(target);
	endRuns();
	return ledger;
}

async function recover(ledger: string): Promise<void> {
	vi.resetModules();
	const script = path.join(import.meta.dirname, '../e2e/recover-owned-run.ts');
	process.argv = [process.execPath, script, path.relative(checkout, ledger), DEPLOYED_URL];
	await import('../e2e/recover-owned-run');
}

const argv = process.argv;
beforeAll(() => {
	git('init', '-q');
	git(
		'-c',
		'user.name=e2e',
		'-c',
		'user.email=e2e@example.com',
		'commit',
		'--allow-empty',
		'-qm',
		'x'
	);
});
beforeEach(() => {
	vi.spyOn(process, 'cwd').mockReturnValue(checkout);
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.stubEnv('AUTH_E2E_TEST_SECRET', 'test-secret');
	vi.stubEnv('E2E_OWNERSHIP_LEDGER', undefined);
	vi.stubGlobal('fetch', async () => Response.json({ keys: [{ kid: 'key', kty: 'RSA' }] }));
	backend.accounts = new Map();
	switchBranch('main');
	backend.refusal = undefined;
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	process.argv = argv;
	for (const directory of ['e2e', '.convex'])
		rmSync(path.join(checkout, directory), { recursive: true, force: true });
});
afterAll(() => rmSync(checkout, { recursive: true, force: true }));

it('starts after a killed local run and deletes what that run left', async () => {
	const killed = await killedRun('local');

	const next = await start('local');

	expect(accountsAt(localUrl('main'))).toEqual(new Set());
	expect(ledgers()).toEqual([next]);
	expect(next).not.toBe(killed);
});

it('names the command that empties the local backend when the cleanup fails', async () => {
	const killed = await killedRun('local');
	backend.refusal = 'the backend is damaged';

	await expect(start('local')).rejects.toThrow(
		/the backend is damaged[^]*RESET_LOCAL_BACKEND=true bun run test:e2e/
	);
	expect(ledgers()).toEqual([killed]);
});

it.each(['local', 'deployed'] as const)(
	'refuses a %s run while a deployed backend may hold accounts of a killed run',
	async (target) => {
		const killed = await killedRun('deployed');

		await expect(start(target)).rejects.toThrow(
			`bun e2e/recover-owned-run.ts ${path.relative(checkout, killed)} ${DEPLOYED_URL}`
		);
		expect(accountsAt(DEPLOYED_URL)).toEqual(new Set([EMAIL]));
		expect(ledgers()).toEqual([killed]);
	}
);

it('refuses to start beside a ledger that names no backend', async () => {
	const unnamed = path.join(checkout, 'e2e', '.auth', 'owned', crypto.randomUUID());
	mkdirSync(unnamed, { recursive: true });
	writeFileSync(path.join(unnamed, 'w0.json'), '{}');

	await expect(start('local')).rejects.toThrow(
		/Unfinished E2E cleanup[^]*RESET_LOCAL_BACKEND=true/
	);
	expect(existsSync(path.join(unnamed, 'w0.json'))).toBe(true);
});

it('leaves the ledger of a local run to the next local run', async () => {
	const killed = await killedRun('local');

	const deployed = await start('deployed');

	expect(accountsAt(localUrl('main'))).toEqual(new Set([EMAIL]));
	expect(ledgers().sort()).toEqual([deployed, killed].sort());
});

it('refuses a second run while a local run is going and keeps its data', async () => {
	const first = await runWithAccount('local');

	await expect(start('local')).rejects.toThrow(STILL_GOING);

	expect(accountsAt(localUrl('main'))).toEqual(new Set([EMAIL]));
	expect(ledgers()).toEqual([first]);
});

it('lets one of two runs start that reach the setup together', async () => {
	mkdirSync(path.join(localState(), 'owned', crypto.randomUUID()), { recursive: true });

	const runs = await Promise.allSettled([start('local'), start('local')]);

	expect(runs.filter((run) => run.status === 'fulfilled')).toHaveLength(1);
	expect(runs.find((run) => run.status === 'rejected')?.reason.message).toContain(STILL_GOING);
	expect(ledgers()).toHaveLength(1);
});

it('keeps the data of a killed run until its branch runs again', async () => {
	await killedRun('local');

	switchBranch('other');
	await start('local');
	expect(accountsAt(localUrl('main'))).toEqual(new Set([EMAIL]));

	switchBranch('main');
	await start('local');
	expect(accountsAt(localUrl('main'))).toEqual(new Set());
});

it('recovers a deployed backend only after the run ended', async () => {
	const run = await runWithAccount('deployed');

	const second = await start('deployed').catch((error: Error) => error.message);
	expect(second).toContain(STILL_GOING);
	expect(second).not.toContain('recover-owned-run');
	await expect(recover(run)).rejects.toThrow(STILL_GOING);
	expect(accountsAt(DEPLOYED_URL)).toEqual(new Set([EMAIL]));

	endRuns();
	await recover(run);
	expect(accountsAt(DEPLOYED_URL)).toEqual(new Set());
	expect(ledgers()).toEqual([]);
});

it.each([
	['a damaged ledger', '{'],
	[
		'an unknown fixture kind',
		JSON.stringify({
			runId: 'run',
			workerIndex: 0,
			userEmails: [],
			recipientEmails: [],
			supportOwners: [],
			fixtures: [{ kind: 'newer', token: 'token' }]
		})
	]
])('starts on an emptied backend after %s', async (_name, content) => {
	const killed = await killedRun('local');
	writeFileSync(path.join(killed, 'w0.json'), content);
	await expect(start('local')).rejects.toThrow('RESET_LOCAL_BACKEND=true bun run test:e2e');

	// RESET_LOCAL_BACKEND deletes the state folder before the backend starts.
	rmSync(localState(), { recursive: true, force: true });

	const next = await start('local');
	expect(ledgers()).toEqual([next]);
});
