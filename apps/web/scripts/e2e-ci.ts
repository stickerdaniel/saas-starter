import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getPreviewBypass } from '../e2e/utils/preview-bypass';
import { httpFailure } from './http-failure';
import { required } from '@repo/tooling/src/required.ts';

export function shardCount(value: string | undefined): number {
	if (value === undefined || value === '') return 1;
	if (!/^[1-9][0-9]*$/.test(value) || Number(value) > 32)
		throw new Error('E2E_PUBLIC_SHARDS must be an integer from 1 to 32');
	return Number(value);
}
export function backendKey(url: string): string {
	// `new URL` silently drops tabs, newlines and edge whitespace; callers export the raw spelling.
	if (!url || /[\s\p{Cc}]/u.test(url)) throw new Error('Expected a backend origin');
	const parsed = new URL(url);
	if (
		!['http:', 'https:'].includes(parsed.protocol) ||
		parsed.username ||
		parsed.password ||
		parsed.pathname !== '/' ||
		parsed.search ||
		parsed.hash
	)
		throw new Error('Expected a backend origin');
	return createHash('sha256').update(parsed.origin).digest('hex');
}

/** Read one JSON document; the deadline covers the headers and the complete body. */
export async function fetchJson(
	url: string | URL,
	init: RequestInit,
	timeoutMs: number,
	fetcher: typeof fetch = fetch
): Promise<unknown> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const error = new Error(`timed out after ${timeoutMs}ms`);
			controller.abort(error);
			reject(error);
		}, timeoutMs);
	});
	const read = async () => {
		const response = await fetcher(url, { ...init, signal: controller.signal });
		if (!response.ok) throw new Error(await httpFailure(response));
		const body = await response.text();
		try {
			return JSON.parse(body) as unknown;
		} catch {
			throw new Error('malformed JSON');
		}
	};
	try {
		return await Promise.race([read(), deadline]);
	} finally {
		clearTimeout(timer);
	}
}

class RevisionMismatch extends Error {}

function servedRevision(version: unknown): string {
	return (JSON.stringify(version) ?? String(version)).slice(0, 120);
}

export function assertMetadata(
	version: unknown,
	config: unknown,
	expected: { sha: string; convexUrl: string; convexSiteUrl: string; versionId?: string }
) {
	const servedVersion = (config as { versionId?: unknown } | null | undefined)?.versionId;
	if (expected.versionId !== undefined && servedVersion !== expected.versionId)
		throw new RevisionMismatch(
			`Preview version changed: served ${JSON.stringify(servedVersion ?? null).slice(0, 80)}, expected ${expected.versionId}`
		);
	if (
		!version ||
		typeof version !== 'object' ||
		!('version' in version) ||
		version.version !== expected.sha
	)
		throw new RevisionMismatch(
			`Preview revision changed or does not match the tested commit: served ${servedRevision(version)}, expected ${expected.sha}`
		);
	if (
		!config ||
		typeof config !== 'object' ||
		!('convexUrl' in config) ||
		!('convexSiteUrl' in config) ||
		config.convexUrl !== expected.convexUrl ||
		config.convexSiteUrl !== expected.convexSiteUrl
	)
		throw new Error('Preview backend discovery changed');
	backendKey(expected.convexUrl);
	backendKey(expected.convexSiteUrl);
}

/** Read the version file, then the discovery file. A failed read of either gets a second and a third read, each 1 s after the last failure; the third failure is final. */
export async function readMetadata(read: (path: string) => Promise<unknown>) {
	const retryMs = 1_000;
	const file = async (path: string) => {
		for (let reads = 1; ; reads++)
			try {
				return await read(path);
			} catch (error) {
				if (reads === 3) throw error;
				console.log(`${(error as Error).message}; reading again in ${retryMs}ms`);
				await new Promise((resolve) => setTimeout(resolve, retryMs));
			}
	};
	return [await file('/_app/version.json'), await file('/.well-known/e2e-config.json')] as const;
}

export type BuildWait = { waitMs: number; stableMs: number };

/**
 * Before execution. Right after a deploy returns, the Worker still answers some
 * requests from the previous version, so a single matching sample does not prove
 * the switch. Each sample opens new connections, so one reused connection cannot
 * hide another edge's answer. Only a Worker has a version ID; any other host has
 * stopped the previous release when its deploy returns, so one sample suffices.
 */
const REVISION_SETTLE = { waitMs: 240_000, workerStableMs: 60_000 };

/** `E2E_REVISION_WAIT_MS` and `E2E_REVISION_STABLE_MS` replace the defaults, for tests of the action steps. */
function revisionSettle(env: NodeJS.ProcessEnv): BuildWait {
	const read = (name: string, fallback: number) => {
		const value = env[name];
		if (value === undefined) return fallback;
		if (!/^\d{1,7}$/.test(value)) throw new Error(`${name} must be a whole number of milliseconds`);
		return Number(value);
	};
	return {
		waitMs: read('E2E_REVISION_WAIT_MS', REVISION_SETTLE.waitMs),
		stableMs: read(
			'E2E_REVISION_STABLE_MS',
			env.E2E_VERSION_ID ? REVISION_SETTLE.workerStableMs : 0
		)
	};
}

/**
 * Sample the stage until every sample for `stableMs` served the deployed version;
 * with `stableMs` 0 the first matching sample passes. A 500 ms pause
 * separates samples. A revision or version mismatch restarts the stable window and is final
 * once no further sample can start before the `waitMs` deadline. Any other
 * failure is final.
 */
export async function waitForVersion(
	sample: () => Promise<readonly [unknown, unknown]>,
	expected: Parameters<typeof assertMetadata>[2],
	{ waitMs, stableMs }: BuildWait
) {
	const sampleMs = 500;
	const deadline = Date.now() + waitMs;
	const pause = () => new Promise((resolve) => setTimeout(resolve, sampleMs));
	let stableSince: number | undefined;
	for (;;) {
		try {
			assertMetadata(...(await sample()), expected);
			stableSince ??= Date.now();
			if (Date.now() - stableSince >= stableMs) return;
			await pause();
		} catch (error) {
			if (!(error instanceof RevisionMismatch) || deadline - Date.now() <= sampleMs) throw error;
			stableSince = undefined;
			console.log(`${error.message}; sampling again in ${sampleMs}ms`);
			await pause();
			if (Date.now() >= deadline) throw error;
		}
	}
}

type TestResult = { status: string };
type Test = { projectName: string; expectedStatus: string; status: string; results: TestResult[] };
type Suite = { suites?: Suite[]; specs?: Array<{ id: string; tests: Test[] }> };
export type Report = { suites: Suite[]; errors?: unknown[] };
export function cases(report: Report): Map<string, Test> {
	const collected = new Map<string, Test>();
	function visit(suite: Suite) {
		for (const spec of suite.specs ?? [])
			for (const test of spec.tests) {
				const key = `${test.projectName}:${spec.id}`;
				if (collected.has(key)) throw new Error(`Duplicate case: ${key}`);
				collected.set(key, test);
			}
		for (const child of suite.suites ?? []) visit(child);
	}
	for (const suite of report.suites) visit(suite);
	return collected;
}
export function reconcile(
	inventory: Report,
	reports: Report[]
): { cases: number; skipped: number; retries: number } {
	const expected = cases(inventory);
	if (!expected.size || !reports.length)
		throw new Error('Missing E2E inventory or execution reports');
	const actual = new Map<string, Test>();
	for (const report of reports) {
		if (report.errors?.length) throw new Error('Playwright reported lifecycle or runner errors');
		const executed = cases(report);
		if (!executed.size) throw new Error('Empty E2E shard');
		for (const [key, test] of executed) {
			if (actual.has(key)) throw new Error(`Duplicate execution: ${key}`);
			if (!expected.has(key)) throw new Error(`Unexpected case: ${key}`);
			if (!test.results.length || !['expected', 'flaky', 'skipped'].includes(test.status))
				throw new Error(`Case did not pass: ${key}`);
			if (test.status === 'skipped' && test.expectedStatus !== 'skipped')
				throw new Error(`Unexplained skip: ${key}`);
			actual.set(key, test);
		}
	}
	for (const key of expected.keys())
		if (!actual.has(key)) throw new Error(`Missing execution: ${key}`);
	return {
		cases: actual.size,
		skipped: [...actual.values()].filter((test) => test.status === 'skipped').length,
		retries: [...actual.values()].reduce(
			(count, test) => count + Math.max(0, test.results.length - 1),
			0
		)
	};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	const [command, option] = process.argv.slice(2);
	const metadata = async () => {
		const headers = { ...getPreviewBypass().headers, 'cache-control': 'no-cache' };
		const get = async (path: string) => {
			try {
				return await fetchJson(
					new URL(path, process.env.PUBLIC_SITE_URL),
					{ headers, redirect: 'error', keepalive: false },
					20_000
				);
			} catch (error) {
				throw new Error(`Preview metadata ${(error as Error).message}: ${path}`, { cause: error });
			}
		};
		return readMetadata(get);
	};
	if (command === 'prepare') {
		const count = shardCount(process.env.E2E_PUBLIC_SHARDS);
		const matrix = {
			shard: count === 1 ? [1] : Array.from({ length: count }, (_, index) => index + 1)
		};
		appendFileSync(
			process.env.GITHUB_OUTPUT!,
			`matrix=${JSON.stringify(matrix)}\ncount=${count}\nbackend-key=${backendKey(process.env.PUBLIC_CONVEX_URL!)}\n`
		);
	} else if (command === 'check') {
		await waitForVersion(
			metadata,
			{
				sha: process.env.E2E_EXPECTED_SHA!,
				convexUrl: process.env.PUBLIC_CONVEX_URL!,
				convexSiteUrl: process.env.PUBLIC_CONVEX_SITE_URL!,
				versionId: process.env.E2E_VERSION_ID || undefined
			},
			option === '--wait-for-revision' ? revisionSettle(process.env) : { waitMs: 0, stableMs: 0 }
		);
		console.log(
			`Preview serves version ${process.env.E2E_VERSION_ID || process.env.E2E_EXPECTED_SHA}`
		);
	} else if (command === 'reconcile') {
		const directory = required(process.argv[3], 'evidence directory argument');
		const files = readdirSync(directory, { recursive: true }).map(String);
		const load = (file: string) =>
			JSON.parse(readFileSync(join(directory, file), 'utf8')) as Report;
		const inventories = files.filter((file) => file.endsWith('inventory.json'));
		if (inventories.length !== 1) throw new Error('Expected exactly one full-suite inventory');
		console.log(
			JSON.stringify(
				reconcile(
					load(required(inventories[0], 'full-suite inventory')),
					files.filter((file) => file.endsWith('results.json')).map(load)
				)
			)
		);
	} else throw new Error('Expected prepare, check or reconcile');
}
