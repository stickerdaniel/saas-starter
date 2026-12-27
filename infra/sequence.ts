import { randomUUID } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseLogLine } from './alchemy-log.ts';
import { BACKEND_ROOT, REPO_ROOT, WEB_ROOT } from './app.ts';
import { ALCHEMY_CLI, ENTRY_ENV, INFRA_ROOT } from './deploy.ts';
import { required } from './inputs.ts';
import { CLOUDFLARE_API, isRecord, STATE_READ_ENV, stateJson } from './probe.ts';
import { STACK_NAME } from './product.ts';
import { cloudflareWorker, resolveStage, type Stage } from './stage.ts';
import { isHostLocal } from './inputs.ts';

const STAGE = 'shape';
export const KEPT_ROWS = ['Functions', 'AfterPush', 'Web'] as const;
const BUILDERS = ['Web', 'WebBuild', 'WebImage'] as const;
const PLANTED_GROUP = 'sequenceRehearsal';
export const PLANTED_ROOTS = [
	path.join(WEB_ROOT, 'package.json'),
	path.join(BACKEND_ROOT, 'confect'),
	path.join(BACKEND_ROOT, 'convex')
];
const REQUEST_TIMEOUT_MS = 20_000;
const FAILED = /^fail\b/;
const STARTED = /^(creating|updating)\b/;

export const VERDICTS = [
	'Deploy exited nonzero',
	'Log: the web build failed before the function push and AfterPush',
	'State rows of Functions, AfterPush and Web unchanged',
	'Web release and /_app/version.json unchanged',
	'Convex serves no planted function'
] as const;

type Row = (typeof KEPT_ROWS)[number];

export interface Reading {
	readonly rows: Readonly<Record<Row, string | undefined>>;
	readonly traffic: string | undefined;
	readonly served: string | null;
}

export type Answer =
	| { readonly kind: 'served' }
	| { readonly kind: 'not served'; readonly detail: string }
	| { readonly kind: 'no answer' };

export interface Attempt {
	readonly marker: string;
	readonly exit: number;
	readonly log: string;
	readonly before: Reading;
	readonly after: Reading;
	readonly answer: Answer;
}

interface Verdict {
	readonly name: (typeof VERDICTS)[number];
	readonly passed: boolean;
	readonly observed: string;
}

const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);

export const backendOrigin = (url: unknown): url is string =>
	typeof url === 'string' &&
	URL.canParse(url) &&
	(url.startsWith('https://') || (url.startsWith('http://') && isHostLocal(new URL(url))));

function logOutcome(log: string, marker: string) {
	const lines = log.split('\n').flatMap((raw) => parseLogLine(raw) ?? []);
	const has = (fqn: string, test: (text: string) => boolean) =>
		lines.some((line) => line.fqn === fqn && test(line.text));
	return {
		buildFailed: BUILDERS.some(
			(fqn) => has(fqn, (text) => text === marker) && has(fqn, (text) => FAILED.test(text))
		),
		pushed: has('Functions', (text) => text.startsWith('Pushing functions')),
		afterPushStarted: has('AfterPush', (text) => STARTED.test(text))
	};
}

const rowStatus = (row: string | undefined) =>
	row === undefined ? 'absent' : String(field(JSON.parse(row), 'status') ?? 'no status');

export function verdicts(attempt: Attempt): Verdict[] {
	const { before, after } = attempt;
	const log = logOutcome(attempt.log, attempt.marker);
	const changed = KEPT_ROWS.filter(
		(row) => before.rows[row] === undefined || before.rows[row] !== after.rows[row]
	);
	const results: Record<(typeof VERDICTS)[number], [boolean, string]> = {
		'Deploy exited nonzero': [attempt.exit !== 0, `exit ${attempt.exit}`],
		'Log: the web build failed before the function push and AfterPush': [
			log.buildFailed && !log.pushed && !log.afterPushStarted,
			[
				`build ${log.buildFailed ? 'failed on the planted postbuild' : 'did not fail on the planted postbuild'}`,
				`Pushing functions ${log.pushed ? 'present' : 'absent'}`,
				`AfterPush ${log.afterPushStarted ? 'started' : 'not started'}`
			].join(', ')
		],
		'State rows of Functions, AfterPush and Web unchanged': [
			changed.length === 0,
			KEPT_ROWS.map(
				(row) =>
					`${row} ${rowStatus(before.rows[row])} -> ${rowStatus(after.rows[row])}${changed.includes(row) ? ' (changed)' : ''}`
			).join(', ')
		],
		'Web release and /_app/version.json unchanged': [
			before.traffic !== undefined &&
				before.served !== null &&
				before.traffic === after.traffic &&
				before.served === after.served,
			`version ${before.traffic ?? 'unknown'} -> ${after.traffic ?? 'unknown'}, serves ${before.served ?? 'nothing'} -> ${after.served ?? 'nothing'}`
		],
		'Convex serves no planted function': [
			attempt.answer.kind === 'not served',
			attempt.answer.kind === 'not served' ? attempt.answer.detail : attempt.answer.kind
		]
	};
	return VERDICTS.map((name) => ({ name, passed: results[name][0], observed: results[name][1] }));
}

function summary(results: readonly Verdict[]): string {
	return [
		'## Failed web build rehearsal',
		'',
		'| Verdict | Result | Observed |',
		'| --- | --- | --- |',
		...results.map(
			({ name, passed, observed }) =>
				`| ${name} | ${passed ? 'PASS' : 'FAIL'} | ${observed.replaceAll('|', '\\|')} |`
		),
		''
	].join('\n');
}

const plantedPostbuild = (marker: string) => `bun -e "console.log('${marker}'); process.exit(3)"`;

const PLANTED_SPEC = `import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';

export default GroupSpec.make().addFunction(
	FunctionSpec.publicQuery({ name: 'marker', args: () => ({}), returns: () => Schema.String })
);
`;

const plantedImpl = (
	marker: string
) => `import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import spec from './${PLANTED_GROUP}.spec';

export default GroupImpl.make(spec).pipe(
	Layer.provide([FunctionImpl.make(spec, 'marker', () => Effect.succeed('${marker}'))]),
	GroupImpl.finalize
);
`;

export function plant(marker: string): void {
	const manifest = path.join(WEB_ROOT, 'package.json');
	const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { scripts: Record<string, string> };
	pkg.scripts.postbuild = plantedPostbuild(marker);
	writeFileSync(manifest, `${JSON.stringify(pkg, null, '\t')}\n`);
	plantFunction(marker);
}

export function plantFunction(marker: string): void {
	const group = path.join(BACKEND_ROOT, 'confect', PLANTED_GROUP);
	writeFileSync(`${group}.spec.ts`, PLANTED_SPEC);
	writeFileSync(`${group}.impl.ts`, plantedImpl(marker));
}

export function files(roots: readonly string[]): Map<string, Buffer> {
	const found = new Map<string, Buffer>();
	for (const root of roots) {
		const entries = root.endsWith('.json')
			? [root]
			: readdirSync(root, { recursive: true, withFileTypes: true })
					.filter((entry) => entry.isFile())
					.map((entry) => path.join(entry.parentPath, entry.name));
		for (const file of entries) found.set(file, readFileSync(file));
	}
	return found;
}

export function restore(saved: ReadonlyMap<string, Buffer>, roots = PLANTED_ROOTS): void {
	const now = files(roots);
	for (const file of now.keys()) if (!saved.has(file)) rmSync(file);
	for (const [file, bytes] of saved) if (!now.get(file)?.equals(bytes)) writeFileSync(file, bytes);
}

export async function stageState(env: NodeJS.ProcessEnv, stage = STAGE): Promise<unknown> {
	const statePath = `${STACK_NAME}/${stage}`;
	const child = Bun.spawn([...ALCHEMY_CLI, 'state', 'read', '--recursive', statePath], {
		cwd: INFRA_ROOT,
		env: { ...env, ...ENTRY_ENV, ...STATE_READ_ENV },
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'inherit'
	});
	const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	if (code !== 0) throw new Error(`alchemy state read ${statePath} exited with ${code}.`);
	return stateJson(statePath, text);
}

export const entry = (state: unknown, fqn: string, stage = STAGE) =>
	field(state, `${STACK_NAME}/${stage}/${fqn}`);

async function servedVersion(env: NodeJS.ProcessEnv, origin: string): Promise<string | null> {
	const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
	try {
		const response = await fetch(new URL('/_app/version.json', origin).href, {
			headers: {
				'cache-control': 'no-cache',
				...(id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {})
			},
			redirect: 'manual',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		const version = response.ok ? field(await response.json(), 'version') : undefined;
		return typeof version === 'string' ? version : null;
	} catch {
		return null;
	}
}

export function latestTraffic(body: unknown): string | undefined {
	const deployments = field(field(body, 'result'), 'deployments');
	if (!Array.isArray(deployments)) return undefined;
	const [latest] = deployments
		.filter((item: unknown) => typeof field(item, 'id') === 'string')
		.toSorted(
			(a: unknown, b: unknown) =>
				Date.parse(String(field(b, 'created_on'))) - Date.parse(String(field(a, 'created_on')))
		);
	const versions = field(latest, 'versions');
	if (!Array.isArray(versions)) return undefined;
	return versions
		.map((version: unknown) => `${field(version, 'version_id')}@${field(version, 'percentage')}`)
		.sort()
		.join(' ');
}

async function traffic(env: NodeJS.ProcessEnv, workerName: string): Promise<string | undefined> {
	const response = await fetch(
		`${CLOUDFLARE_API}/accounts/${required(env, 'CLOUDFLARE_ACCOUNT_ID')}/workers/scripts/${workerName}/deployments`,
		{
			headers: { authorization: `Bearer ${required(env, 'CLOUDFLARE_API_TOKEN')}` },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		}
	);
	if (!response.ok) throw new Error(`Cloudflare answered ${response.status}.`);
	return latestTraffic(await response.json());
}

async function read(
	env: NodeJS.ProcessEnv,
	stage: Stage
): Promise<Reading & { readonly convexUrl: unknown }> {
	const state = await stageState(env);
	const worker = cloudflareWorker(stage);
	const row = (fqn: Row) => {
		const value = entry(state, fqn);
		return value === undefined ? undefined : JSON.stringify(value);
	};
	return {
		rows: { Functions: row('Functions'), AfterPush: row('AfterPush'), Web: row('Web') },
		traffic: await traffic(env, worker.workerName),
		served: await servedVersion(env, worker.platformUrl),
		convexUrl: field(field(entry(state, 'Backend'), 'attr'), 'url')
	};
}

export async function plantedAnswer(convexUrl: unknown, marker: string): Promise<Answer> {
	if (!backendOrigin(convexUrl)) return { kind: 'no answer' };
	try {
		const response = await fetch(new URL('/api/query', convexUrl).href, {
			method: 'POST',
			redirect: 'error',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				path: `${PLANTED_GROUP}:marker`,
				format: 'convex_encoded_json',
				args: [{}]
			}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		if (response.status >= 500) return { kind: 'no answer' };
		const text = await response.text();
		const body: unknown = (() => {
			try {
				return JSON.parse(text);
			} catch {
				return undefined;
			}
		})();
		if (field(body, 'status') === 'success' && field(body, 'value') === marker)
			return { kind: 'served' };
		const message = field(body, 'errorMessage');
		return {
			kind: 'not served',
			detail: `answered ${response.status}: ${(typeof message === 'string' ? message : text).split('\n')[0]?.slice(0, 120) ?? ''}`
		};
	} catch {
		return { kind: 'no answer' };
	}
}

export async function tee(stream: ReadableStream<Uint8Array>, sink: NodeJS.WriteStream) {
	const chunks: Uint8Array[] = [];
	for await (const chunk of stream) {
		sink.write(chunk);
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString('utf8');
}

async function plantedDeploy(env: NodeJS.ProcessEnv, marker: string) {
	const saved = files(PLANTED_ROOTS);
	try {
		plant(marker);
		const child = Bun.spawn(
			[process.execPath, path.join(INFRA_ROOT, 'deploy.ts'), '--stage', STAGE],
			{ cwd: REPO_ROOT, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }
		);
		const [stdout, stderr, exit] = await Promise.all([
			tee(child.stdout, process.stdout),
			tee(child.stderr, process.stderr),
			child.exited
		]);
		return { exit, log: `${stdout}\n${stderr}` };
	} finally {
		restore(saved);
	}
}

async function main(env: NodeJS.ProcessEnv): Promise<number> {
	const stage = resolveStage(STAGE, env, (_kind, platformUrl) => platformUrl);
	const before = await read(env, stage);
	const marker = `sequence-${randomUUID()}`;
	const { exit, log } = await plantedDeploy(env, marker);
	const after = await read(env, stage);
	const results = verdicts({
		marker,
		exit,
		log,
		before,
		after,
		answer: await plantedAnswer(before.convexUrl, marker)
	});
	for (const { name, passed, observed } of results)
		console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}: ${observed}`);
	if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary(results)}\n`);
	return results.every((result) => result.passed) ? 0 : 1;
}

if (import.meta.main) {
	process.exitCode = await main(process.env).catch((error: unknown) => {
		console.log(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	});
}
