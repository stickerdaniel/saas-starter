import { createHmac } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { WEB_ROOT } from './app.ts';
import { required } from './inputs.ts';
import { CLOUDFLARE_API, isRecord } from './probe.ts';
import { PRODUCT } from './product.ts';

export const ROW_THREAD = 'rehearsal-run2';
export const CONFLICT_SITE_URL = 'https://rehearsal-conflict.example.com';
const HAND_SET = 'REHEARSAL_HAND_SET';
const HAND_SECRET = 'REHEARSAL_SECRET';
const KEPT_RESOURCES = ['Web', 'Backend', 'Functions'] as const;
const OBSERVED_BINDINGS = [
	'CONVEX_DEPLOY_KEY',
	'CONVEX_MANAGEMENT_TOKEN',
	'CONVEX_PREVIEW_DEPLOY_KEY',
	'__VARLOCK_ENV',
	'PUBLIC_CONVEX_URL',
	'PUBLIC_CONVEX_SITE_URL'
] as const;
const LABELS = ['A', 'B', 'C'] as const;
const REQUEST_TIMEOUT_MS = 20_000;

type Label = (typeof LABELS)[number];

export type Digest = (value: string) => string;

interface Item {
	readonly type?: string;
	readonly digest?: string;
}

export interface Binding extends Item {
	readonly type: string;
}

export interface Snapshot {
	readonly deployment: string;
	readonly row: string | null;
	readonly convexEnv: Readonly<Record<string, string>>;
	readonly bindings: Readonly<Record<string, Binding>>;
}

export interface Observed {
	readonly deployment: unknown;
	readonly documents: string;
	readonly convexEnv: Readonly<Record<string, string>>;
	readonly settings: unknown;
}

export const hmac =
	(key: Uint8Array): Digest =>
	(value) =>
		createHmac('sha256', key).update(value).digest('hex');

const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);

function deploymentName(body: unknown): string {
	const name = field(body, 'name');
	if (typeof name !== 'string' || name === '')
		throw new Error('The Convex project lists no default production deployment.');
	return name;
}

function rowId(documents: string): string | null {
	const ids = documents
		.split('\n')
		.filter((line) => line.trim() !== '')
		.map((line): unknown => JSON.parse(line))
		.filter((document) => field(document, 'threadId') === ROW_THREAD)
		.map((document) => String(field(document, '_id')));
	if (ids.length > 1) throw new Error(`aiUsage holds ${ids.length} rows of ${ROW_THREAD}.`);
	return ids[0] ?? null;
}

function workerBindings(settings: unknown, digest: Digest): Record<string, Binding> {
	const bindings = field(field(settings, 'result'), 'bindings');
	if (!Array.isArray(bindings)) throw new Error('Cloudflare listed no bindings.');
	return Object.fromEntries(
		bindings.map((binding: unknown) => {
			const name = field(binding, 'name');
			const type = field(binding, 'type');
			const text = field(binding, 'text');
			if (typeof name !== 'string' || typeof type !== 'string')
				throw new Error('Cloudflare listed a binding without name or type.');
			return [
				name,
				type === 'plain_text' && typeof text === 'string'
					? { type, digest: digest(text) }
					: { type }
			];
		})
	);
}

export const snapshot = (observed: Observed, digest: Digest): Snapshot => ({
	deployment: deploymentName(observed.deployment),
	row: rowId(observed.documents),
	convexEnv: Object.fromEntries(
		Object.entries(observed.convexEnv).map(([name, value]) => [name, digest(value)])
	),
	bindings: workerBindings(observed.settings, digest)
});

const LOG_LINE = /^\[\d{2}:\d{2}:\d{2}\.\d{3}\] [A-Z]+: \[([^\]]+)\] (.*)$/;
export const NOTE_DASH = String.fromCodePoint(0x2014);
const ACTION = new RegExp(`^(creating replacement|[a-z]+)(?= \\(| ${NOTE_DASH}|$)`);
const PLAN_ACTIONS = new Set([
	'create',
	'update',
	'adopted',
	'replace',
	'delete',
	'orphaned',
	'noop'
]);
const DESTRUCTIVE_ACTIONS = new Set([
	'replace',
	'replacing',
	'creating replacement',
	'replaced',
	'delete',
	'deleting',
	'deleted',
	'orphaned',
	'orphaning'
]);
const REMOVED_SECRET = /Deleting removed secret (\S+) \.\.\./g;

export interface StackLog {
	readonly destructive: readonly string[];
	readonly unplanned: readonly string[];
	readonly unbound: readonly string[];
	readonly removedSecrets: readonly string[];
}

const isKept = (fqn: string) => KEPT_RESOURCES.some((resource) => resource === fqn);

export function parseLogLine(
	raw: string
): { readonly fqn: string; readonly text: string } | undefined {
	const [, fqn, text] = LOG_LINE.exec(stripVTControlCharacters(raw).trimEnd()) ?? [];
	return fqn === undefined || text === undefined ? undefined : { fqn, text };
}

export function readStackLog(log: string): StackLog {
	const destructive = new Set<string>();
	const planned = new Set<string>();
	const unbound = new Set<string>();
	const removedSecrets = new Set<string>();
	for (const raw of log.split('\n')) {
		for (const [, name] of stripVTControlCharacters(raw).matchAll(REMOVED_SECRET))
			if (name) removedSecrets.add(name);
		const { fqn, text } = parseLogLine(raw) ?? {};
		const action = text === undefined ? undefined : ACTION.exec(text)?.[1];
		if (!fqn || !action) continue;
		if (action === 'unbind' && fqn.includes('/')) unbound.add(fqn);
		if (!isKept(fqn)) continue;
		if (PLAN_ACTIONS.has(action)) planned.add(fqn);
		if (DESTRUCTIVE_ACTIONS.has(action)) destructive.add(`${fqn} ${action}`);
	}
	return {
		destructive: [...destructive],
		unplanned: KEPT_RESOURCES.filter((resource) => !planned.has(resource)),
		unbound: [...unbound],
		removedSecrets: [...removedSecrets]
	};
}

export interface Evidence {
	readonly snapshots: Readonly<Record<Label, Snapshot>>;
	readonly stackLog: StackLog;
	readonly expected: { readonly origin: string; readonly conflict: string };
	readonly probePassed: boolean;
	readonly httpPassed: boolean;
}

export interface Acceptance {
	readonly name: string;
	readonly passed: boolean;
	readonly detail?: string;
}

export function acceptance(evidence: Evidence): readonly Acceptance[] {
	const { A, B, C } = evidence.snapshots;
	const sameAsA = (read: (snapshot: Snapshot) => string | null | undefined) => {
		const value = read(A);
		return value !== undefined && value !== null && read(B) === value && read(C) === value;
	};
	const { destructive, unplanned } = evidence.stackLog;
	const stackProblems = [
		...destructive,
		...unplanned.map((resource) => `no plan row for ${resource}`)
	];
	return [
		{ name: 'Same Convex deployment in A, B and C', passed: sameAsA((s) => s.deployment) },
		{
			name: 'Stack log: no replace or delete of Web, Backend and Functions',
			passed: stackProblems.length === 0,
			...(stackProblems.length > 0 && { detail: stackProblems.join('; ') })
		},
		{ name: 'aiUsage row in B and C with the _id of A', passed: sameAsA((s) => s.row) },
		{
			name: `${HAND_SET} in B and C, same as A`,
			passed: sameAsA((s) => s.convexEnv[HAND_SET])
		},
		{
			name: `${HAND_SECRET} bound in B and C`,
			passed: [B, C].every((s) => s.bindings[HAND_SECRET] !== undefined)
		},
		{
			name: 'Convex SITE_URL: conflict value in A, pair origin in B',
			passed:
				A.convexEnv.SITE_URL === evidence.expected.conflict &&
				B.convexEnv.SITE_URL === evidence.expected.origin
		},
		{
			name: 'CAPABILITY_PROFILE same in A, B and C',
			passed: sameAsA((s) => s.convexEnv.CAPABILITY_PROFILE)
		},
		{ name: 'B: probe passed', passed: evidence.probePassed },
		{ name: 'C: HTTP check passed', passed: evidence.httpPassed }
	];
}

function bindingChanges(evidence: Evidence, from: Label, to: Label): string[] {
	const before = evidence.snapshots[from].bindings;
	const after = evidence.snapshots[to].bindings;
	return [
		...Object.entries(after)
			.filter(([name]) => before[name] === undefined)
			.map(([name, binding]) => `${from} to ${to}: ${name} appears, ${binding.type}`),
		...Object.keys(before)
			.filter((name) => after[name] === undefined)
			.map((name) => `${from} to ${to}: ${name} disappears`)
	].sort();
}

export function findings(evidence: Evidence): readonly string[] {
	return [
		...(['B', 'C'] as const).flatMap((label) =>
			OBSERVED_BINDINGS.map((name) => {
				const binding = evidence.snapshots[label].bindings[name];
				return `${label}: ${name} ${binding ? `present, ${binding.type}` : 'absent'}`;
			})
		),
		...bindingChanges(evidence, 'A', 'B'),
		...bindingChanges(evidence, 'B', 'C'),
		...evidence.stackLog.unbound.map((fqn) => `Stack log: unbind ${fqn}`),
		...evidence.stackLog.removedSecrets.map((name) => `Stack log: deleted removed secret ${name}`)
	];
}

type Verdict = 'present' | 'absent' | 'same as A' | 'changed';

function verdict(label: Label, a: Item | undefined, item: Item | undefined): Verdict {
	if (item === undefined) return 'absent';
	if (label === 'A' || a === undefined) return 'present';
	if (a.type !== item.type || a.digest !== item.digest) return 'changed';
	return item.digest === undefined ? 'present' : 'same as A';
}

type Row = readonly [string, (snapshot: Snapshot) => Item | undefined];

function table(title: string, rows: readonly Row[], snapshots: Evidence['snapshots']): string[] {
	const cell = (label: Label, read: Row[1]) => {
		const item = read(snapshots[label]);
		const word = verdict(label, read(snapshots.A), item);
		return item?.type ? `${word}, ${item.type}` : word;
	};
	return [
		`### ${title}`,
		'',
		'| Item | A | B | C |',
		'| --- | --- | --- | --- |',
		...rows.map(([name, read]) => `| ${name} | ${LABELS.map((l) => cell(l, read)).join(' | ')} |`),
		''
	];
}

const names = (snapshots: Evidence['snapshots'], pick: (s: Snapshot) => object) =>
	[...new Set(LABELS.flatMap((label) => Object.keys(pick(snapshots[label]))))].sort();

const digestItem = (digest: string | null | undefined): Item | undefined =>
	digest === undefined || digest === null ? undefined : { digest };

export function summary(evidence: Evidence): { readonly text: string; readonly passed: boolean } {
	const lines = acceptance(evidence);
	const { snapshots } = evidence;
	const convexRows: Row[] = [
		['deployment', (s) => digestItem(s.deployment)],
		['aiUsage row', (s) => digestItem(s.row)],
		...names(snapshots, (s) => s.convexEnv).map((name): Row => [
			name,
			(s) => digestItem(s.convexEnv[name])
		])
	];
	const bindingRows = names(snapshots, (s) => s.bindings).map((name): Row => [
		name,
		(s) => s.bindings[name]
	]);
	return {
		passed: lines.every((line) => line.passed),
		text: [
			'## Adoption rehearsal',
			'',
			'| Acceptance | Result |',
			'| --- | --- |',
			...lines.map(
				(line) =>
					`| ${line.name}${line.detail ? ` (${line.detail})` : ''} | ${line.passed ? 'PASS' : 'FAIL'} |`
			),
			'',
			'### Findings',
			'',
			...findings(evidence).map((finding) => `- ${finding}`),
			'',
			...table('Convex', convexRows, snapshots),
			...table('Worker bindings', bindingRows, snapshots)
		].join('\n')
	};
}

export interface HttpDeps {
	readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
	readonly now: () => number;
	readonly sleep: (ms: number) => Promise<void>;
	readonly wait: {
		readonly deadlineMs: number;
		readonly intervalMs: number;
		readonly stableMs: number;
	};
}

async function failingRoutes(origin: string, sha: string, deps: HttpDeps): Promise<string[]> {
	const answers = async (pathname: string, accept: (response: Response) => Promise<boolean>) => {
		try {
			const response = await deps.fetch(new URL(pathname, origin).href, {
				headers: { 'cache-control': 'no-cache' },
				redirect: 'manual',
				keepalive: false,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
			return (await accept(response)) ? [] : [pathname];
		} catch {
			return [pathname];
		}
	};
	const ok = async (response: Response) => {
		await response.body?.cancel();
		return response.status === 200;
	};
	const routes = await Promise.all([
		answers(
			'/_app/version.json',
			async (response) => response.status === 200 && field(await response.json(), 'version') === sha
		),
		answers('/en', ok),
		answers('/api/auth/ok', ok)
	]);
	return routes.flat();
}

export async function httpCheck(
	origin: string,
	sha: string,
	deps: HttpDeps
): Promise<string | undefined> {
	const { deadlineMs, intervalMs, stableMs } = deps.wait;
	const deadline = deps.now() + deadlineMs;
	let stableSince: number | undefined;
	for (;;) {
		const failing = await failingRoutes(origin, sha, deps);
		if (failing.length > 0) stableSince = undefined;
		else stableSince ??= deps.now();
		if (stableSince !== undefined && deps.now() - stableSince >= stableMs) return undefined;
		if (deadline - deps.now() <= intervalMs)
			return failing.length > 0
				? `${failing.join(', ')} failed at the deadline`
				: `served the commit for less than ${stableMs / 1000}s`;
		await deps.sleep(intervalMs);
	}
}

export async function getJson(url: string, token: string, service: string): Promise<unknown> {
	const response = await fetch(url, {
		headers: { authorization: `Bearer ${token}` },
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`${service} answered ${response.status}.`);
	return response.json();
}

async function convex(args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
	const child = Bun.spawn([process.execPath, 'x', 'convex', ...args], {
		cwd: WEB_ROOT,
		env,
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'inherit'
	});
	const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	if (code !== 0) throw new Error(`convex ${args.slice(0, 2).join(' ')} exited with ${code}.`);
	return text;
}

async function observe(env: NodeJS.ProcessEnv): Promise<Observed> {
	const envNames = (await convex(['env', 'list', '--names-only'], env))
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '');
	const [deployment, documents, values, settings] = await Promise.all([
		getJson(
			`https://api.convex.dev/v1/projects/${required(env, 'CONVEX_PROJECT_ID')}/deployment?defaultProd=true`,
			required(env, 'CONVEX_ACCESS_TOKEN'),
			'Convex'
		),
		convex(['data', 'aiUsage', '--format', 'jsonLines', '--limit', '1000'], env),
		Promise.all(
			envNames.map(
				async (name) =>
					[name, (await convex(['env', 'get', name], env)).replace(/\n$/, '')] as const
			)
		),
		getJson(
			`${CLOUDFLARE_API}/accounts/${required(env, 'CLOUDFLARE_ACCOUNT_ID')}/workers/scripts/${PRODUCT.name}/settings`,
			required(env, 'CLOUDFLARE_API_TOKEN'),
			'Cloudflare'
		)
	]);
	return { deployment, documents, convexEnv: Object.fromEntries(values), settings };
}

function digestFrom(env: NodeJS.ProcessEnv): Digest {
	const key = required(env, 'REHEARSAL_HMAC_KEY');
	if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('REHEARSAL_HMAC_KEY must be 32 bytes in hex.');
	return hmac(Buffer.from(key, 'hex'));
}

function option(value: string | boolean | undefined, name: string): string {
	if (typeof value !== 'string' || value === '') throw new Error(`--${name} is required.`);
	return value;
}

async function main(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
	const { positionals, values } = parseArgs({
		args: [...args],
		options: {
			out: { type: 'string' },
			dir: { type: 'string' },
			origin: { type: 'string' },
			sha: { type: 'string' },
			probe: { type: 'string' },
			http: { type: 'string' }
		},
		strict: true,
		allowPositionals: true
	});
	switch (positionals[0]) {
		case 'snapshot': {
			const out = option(values.out, 'out');
			const taken = snapshot(await observe(env), digestFrom(env));
			writeFileSync(out, JSON.stringify(taken), { mode: 0o600 });
			console.log(
				`${path.basename(out)}: ${Object.keys(taken.convexEnv).length} Convex env names, ${Object.keys(taken.bindings).length} bindings`
			);
			return 0;
		}
		case 'http': {
			const failure = await httpCheck(option(values.origin, 'origin'), option(values.sha, 'sha'), {
				fetch: (url, init) => fetch(url, init),
				now: Date.now,
				sleep: (ms) => Bun.sleep(ms),
				wait: { deadlineMs: 180_000, intervalMs: 3_000, stableMs: 60_000 }
			});
			console.log(failure === undefined ? 'ok    pair serves the commit' : `FAIL  ${failure}`);
			return failure === undefined ? 0 : 1;
		}
		case 'compare': {
			const dir = option(values.dir, 'dir');
			const digest = digestFrom(env);
			const load = (label: Label) =>
				JSON.parse(readFileSync(path.join(dir, `${label}.json`), 'utf8')) as Snapshot;
			const { text, passed } = summary({
				snapshots: { A: load('A'), B: load('B'), C: load('C') },
				stackLog: readStackLog(readFileSync(path.join(dir, 'stack.log'), 'utf8')),
				expected: {
					origin: digest(option(values.origin, 'origin')),
					conflict: digest(CONFLICT_SITE_URL)
				},
				probePassed: option(values.probe, 'probe') === 'success',
				httpPassed: option(values.http, 'http') === 'success'
			});
			console.log(text);
			if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
			return passed ? 0 : 1;
		}
		default:
			throw new Error('Pass one of snapshot, http and compare.');
	}
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), process.env).catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	});
}
