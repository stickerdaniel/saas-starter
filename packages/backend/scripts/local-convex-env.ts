import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LOCAL_CONVEX_READY_TIMEOUT_MS } from './local-convex-binary.ts';

export const LOCAL_SEEDED_ADMIN = {
	email: 'admin@local.dev',
	password: 'LocalDevAdmin123!',
	name: 'Local Admin'
} as const;

export const MANAGED_LOCAL_PROVIDER_KEYS = [
	'RESEND_API_KEY',
	'AUTH_EMAIL',
	'EMAIL_ASSET_URL',
	'AUTUMN_SECRET_KEY',
	'OPENROUTER_API_KEY'
] as const;

/**
 * Synchronize only provider values whose absence means deliberate local removal.
 * Other backend values persist when omitted from `.env.convex.local`.
 */
export function getManagedProviderUpdates(
	environment: Readonly<Record<string, string>>
): Record<(typeof MANAGED_LOCAL_PROVIDER_KEYS)[number], string | null> {
	return Object.fromEntries(
		MANAGED_LOCAL_PROVIDER_KEYS.map((key) => [key, environment[key] ?? null])
	) as Record<(typeof MANAGED_LOCAL_PROVIDER_KEYS)[number], string | null>;
}

/**
 * The origin of a developer-supplied URL, for logging.
 *
 * `.env.convex.local` holds secrets, and a URL a developer typed can carry
 * userinfo or a query token. Such a value reaches the console only in the
 * warning about an ignored `SITE_URL`, so it is reduced to scheme, host and
 * port: enough to say which stale value is ignored, without the
 * credential-bearing parts.
 */
export function logSafeOrigin(value: string): string {
	try {
		return new URL(value).origin;
	} catch {
		return '<unparseable>';
	}
}

export function computeLocalConvexStateId(projectDir: string, suffix?: string): string {
	const result = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
		cwd: projectDir,
		encoding: 'utf-8',
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const gitBranch = result.status === 0 && result.stdout ? result.stdout.trim() : 'unknown';
	const input = suffix ? `${gitBranch}:${projectDir}:${suffix}` : `${gitBranch}:${projectDir}`;
	const hash = createHash('sha256').update(input).digest('hex').slice(0, 16);
	const sanitizedBranch = gitBranch.replace(/[^a-zA-Z0-9-]/g, '-');
	const sanitizedSuffix = suffix ? `-${suffix.replace(/[^a-zA-Z0-9-]/g, '-')}` : '';
	return `${sanitizedBranch}${sanitizedSuffix}-${hash}`;
}

/** Separates the state of the `dev:test` stack from the one of `dev`. */
export const TEST_STATE_SUFFIX = 'e2e';

function persistentSecret(file: string): string {
	const existing = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
	if (existing) return existing;
	const secret = randomBytes(32).toString('hex');
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, `${secret}\n`, { mode: 0o600 });
	return secret;
}

export function localBetterAuthSecret(projectDir: string, suffix?: string): string {
	const stateId = computeLocalConvexStateId(projectDir, suffix);
	return persistentSecret(path.join(projectDir, '.convex', stateId, 'better-auth-secret'));
}

/**
 * The generated `AUTH_E2E_TEST_SECRET` of the local test backend. Its file lies beside the
 * state folder, because `RESET_LOCAL_BACKEND` deletes the folder after Playwright read the value.
 */
export function localTestSecret(projectDir: string): string {
	const stateId = computeLocalConvexStateId(projectDir, TEST_STATE_SUFFIX);
	return persistentSecret(path.join(projectDir, '.convex', `${stateId}.auth-e2e-test-secret`));
}

export type LocalConvexMode = 'dev' | 'dev:test';

export function localConvexMode(env: NodeJS.ProcessEnv): LocalConvexMode | undefined {
	const lifecycle = env.npm_lifecycle_event;
	return (lifecycle === 'dev' || lifecycle === 'dev:test') && !env.CI ? lifecycle : undefined;
}

/** Below `.convex`: the outcome of the first deploy of a test server, removed before each start. */
export const TEST_STARTUP_STATUS = 'startup-dev-test.json';

const DEFAULT_DEPLOY_TIMEOUT_MS = 180_000;
const STARTUP_MARGIN_MS = 60_000;

export function parseDeployTimeout(env: NodeJS.ProcessEnv): number {
	const raw = env.LOCAL_CONVEX_DEPLOY_TIMEOUT_MS;
	if (raw === undefined || raw.trim() === '') return DEFAULT_DEPLOY_TIMEOUT_MS;
	const timeout = Number(raw);
	if (!Number.isSafeInteger(timeout) || timeout < 1) {
		throw new Error(
			`LOCAL_CONVEX_DEPLOY_TIMEOUT_MS="${raw}" is not a valid deploy timeout. Expected a positive integer of milliseconds.`
		);
	}
	return timeout;
}

export function localConvexStartupBudget(env: NodeJS.ProcessEnv): number {
	return LOCAL_CONVEX_READY_TIMEOUT_MS + parseDeployTimeout(env) + STARTUP_MARGIN_MS;
}
