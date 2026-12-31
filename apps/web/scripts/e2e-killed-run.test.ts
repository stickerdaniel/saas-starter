// @vitest-environment node
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

const LOCAL_URL = 'http://127.0.0.1:4320';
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
	accounts: new Map<string, Set<string>>(),
	refusal: undefined as string | undefined
}));

vi.mock('varlock/auto-load', () => ({}));
vi.mock('../e2e/utils/site-url', () => ({ resolveSiteUrl: () => 'https://preview.example.com' }));
vi.mock('../e2e/utils/convex-url', () => ({
	waitForConvexUrl: async () => (backend.local ? LOCAL_URL : DEPLOYED_URL),
	resolveConvexUrl: () => (backend.local ? LOCAL_URL : DEPLOYED_URL),
	usesLocalTestBackend: () => backend.local
}));
vi.mock('../e2e/utils/backend-readiness', () => ({ waitForBackendReady: vi.fn() }));
vi.mock('../e2e/utils/preview-bypass', () => ({ getPreviewBypass: () => ({ headers: {} }) }));
vi.mock('@repo/backend/scripts/test-backend-exit.ts', () => ({
	testServerLogFile: () => '.convex/.test-server.log',
	watchTestBackendExit: () => () => {}
}));
vi.mock('convex/browser', () => ({
	ConvexHttpClient: class {
		readonly accounts: Set<string>;
		constructor(url: string) {
			this.accounts = backend.accounts.get(url) ?? new Set();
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

import globalSetup from '../e2e/global-setup';
import { ownTestEmail } from '../e2e/utils/owned-test-data';

const EMAIL = 'killed@e2e.example.com';
const owned = path.join(checkout, 'e2e', '.auth', 'owned');
const ledgers = () => readdirSync(owned);

async function start(target: 'local' | 'deployed'): Promise<string> {
	backend.local = target === 'local';
	await globalSetup();
	return process.env.E2E_OWNERSHIP_RUN_ID!;
}

/** A run that created an account and was killed before its teardown. */
async function killedRun(target: 'local' | 'deployed'): Promise<string> {
	const runId = await start(target);
	vi.stubEnv('TEST_WORKER_INDEX', '0');
	ownTestEmail(EMAIL, 'userEmails');
	backend.accounts.get(target === 'local' ? LOCAL_URL : DEPLOYED_URL)!.add(EMAIL);
	return runId;
}

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.stubEnv('AUTH_E2E_TEST_SECRET', 'test-secret');
	vi.stubEnv('E2E_OWNERSHIP_RUN_ID', undefined);
	vi.stubGlobal('fetch', async () => Response.json({ keys: [{ kid: 'key', kty: 'RSA' }] }));
	backend.accounts = new Map([
		[LOCAL_URL, new Set()],
		[DEPLOYED_URL, new Set()]
	]);
	backend.refusal = undefined;
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(owned, { recursive: true, force: true });
});
afterAll(() => rmSync(checkout, { recursive: true, force: true }));

it('starts after a killed local run and deletes what that run left', async () => {
	const killed = await killedRun('local');

	const next = await start('local');

	expect(backend.accounts.get(LOCAL_URL)).toEqual(new Set());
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
			`bun e2e/recover-owned-run.ts ${killed} ${DEPLOYED_URL}`
		);
		expect(backend.accounts.get(DEPLOYED_URL)).toEqual(new Set([EMAIL]));
		expect(ledgers()).toEqual([killed]);
	}
);

it('refuses to start beside a ledger that names no backend', async () => {
	const unnamed = path.join(owned, crypto.randomUUID());
	mkdirSync(unnamed, { recursive: true });
	writeFileSync(path.join(unnamed, 'w0.json'), '{}');

	await expect(start('local')).rejects.toThrow('Unfinished E2E cleanup');
	expect(existsSync(path.join(unnamed, 'w0.json'))).toBe(true);
});

it('leaves the ledger of a local run to the next local run', async () => {
	const killed = await killedRun('local');

	const deployed = await start('deployed');

	expect(backend.accounts.get(LOCAL_URL)).toEqual(new Set([EMAIL]));
	expect(ledgers().sort()).toEqual([deployed, killed].sort());
});
