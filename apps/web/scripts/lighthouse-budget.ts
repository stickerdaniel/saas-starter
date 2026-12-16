import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inPathSets, type Tree } from '@repo/tooling/src/path-sets.ts';
import { httpFailure } from './http-failure';

const BUDGET_FILE = 'lighthouse-budget.json';
export const LIGHTHOUSE = 'lighthouse@12.8.2';
const PAGE = '/en';
const ATTEMPTS = 3;
export const ATTEMPT_MS = 180_000;
const LIGHTHOUSE_ENV = { BUN_CONFIG_HTTP_IDLE_TIMEOUT: '30' } as const;
const MIN_ATTEMPT_MS = 60_000;
const CHROME_FLAGS = ['--headless=new', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];

const METRICS = {
	'first-contentful-paint': { label: 'FCP', unit: ' ms' },
	'largest-contentful-paint': { label: 'LCP', unit: ' ms' },
	'total-blocking-time': { label: 'TBT', unit: ' ms' },
	'cumulative-layout-shift': { label: 'CLS', unit: '' },
	'speed-index': { label: 'SI', unit: ' ms' }
} as const;
type Metric = keyof typeof METRICS;
const METRIC_IDS = Object.keys(METRICS) as Metric[];

const FORM_FACTORS = {
	desktop: ['--preset=desktop'],
	mobile: []
} as const satisfies Record<string, readonly string[]>;
type FormFactor = keyof typeof FORM_FACTORS;

export interface Sample {
	score: number;
	metrics: Record<Metric, number>;
}

export interface FormFactorBudget {
	minScore: number;
	max: Record<Metric, number>;
}

type LighthouseBudget = Record<FormFactor, FormFactorBudget>;

const SOURCES =
	'(?:apps/web/src|packages/backend/(?:confect|convex|convex-components|shared)|packages/(?:emails|product-config|ui)/src)/';
const LANDING_INDEPENDENT = [
	/^docs\//,
	new RegExp(String.raw`^(?!${SOURCES}).*\.md$`),
	/^apps\/web\/e2e\//,
	new RegExp(String.raw`^(?!${SOURCES}).*\.(?:test|spec)\.ts$`),
	new RegExp(String.raw`^(?!${SOURCES})(?:.*/)?test-fixtures/`),
	/^\.github\/(?!workflows\/deploy-stage\.yml$)/
];

const SOURCE = new RegExp(`^${SOURCES}`);
const SOURCE_TREE: Tree = {
	layout: 'workspace',
	workspaces: [
		'apps/web/',
		'packages/backend/',
		'packages/ui/',
		'packages/emails/',
		'packages/product-config/'
	]
};

const isTestSource = (file: string) =>
	SOURCE.test(file) && inPathSets(SOURCE_TREE, file, ['tests']);

export const canChangeLanding = (files: readonly string[]) =>
	files.some(
		(file) => !isTestSource(file) && !LANDING_INDEPENDENT.some((pattern) => pattern.test(file))
	);

export function median(values: readonly number[]): number {
	if (values.length === 0) throw new Error('Expected at least one value');
	const sorted = values.toSorted((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const mapMetrics = (value: (id: Metric) => number) =>
	Object.fromEntries(METRIC_IDS.map((id) => [id, value(id)])) as Record<Metric, number>;

export const summarize = (samples: readonly Sample[]): Sample => ({
	score: median(samples.map(({ score }) => score)),
	metrics: mapMetrics((id) => median(samples.map(({ metrics }) => metrics[id])))
});

const plain = (id: Metric, value: number) =>
	id === 'cumulative-layout-shift' ? value.toFixed(3) : String(Math.round(value));
const format = (id: Metric, value: number) => `${plain(id, value)}${METRICS[id].unit}`;

export function breaches(measured: Sample, budget: FormFactorBudget): string[] {
	const score =
		measured.score < budget.minScore ? [`score ${measured.score} < ${budget.minScore}`] : [];
	const metrics = METRIC_IDS.filter((id) => measured.metrics[id] > budget.max[id]).map(
		(id) =>
			`${METRICS[id].label} ${format(id, measured.metrics[id])} > ${format(id, budget.max[id])}`
	);
	return [...score, ...metrics];
}

interface LighthouseReport {
	runtimeError?: { code: string; message: string };
	mainDocumentUrl?: string;
	finalDisplayedUrl?: string;
	categories: { performance?: { score: number | null } };
	audits: Record<string, { numericValue?: number } | undefined>;
}

function readSample(file: string, url: string): Sample | string {
	const report: LighthouseReport = JSON.parse(fs.readFileSync(file, 'utf8'));
	if (report.runtimeError) return `${report.runtimeError.code}: ${report.runtimeError.message}`;
	for (const landed of [report.mainDocumentUrl, report.finalDisplayedUrl])
		if (landed !== url) return `audited ${landed ?? 'no URL'} instead of ${url}`;
	const score = report.categories.performance?.score;
	if (score === null || score === undefined) return 'no performance score';
	const missing = METRIC_IDS.filter((id) => report.audits[id]?.numericValue === undefined);
	if (missing.length > 0) return `no value for ${missing.join(', ')}`;
	return {
		score: Math.round(score * 100),
		metrics: mapMetrics((id) => report.audits[id]!.numericValue!)
	};
}

const versionUrl = (base: string) => new URL('/_app/version.json', base);

type RequestHeaders = Readonly<Record<string, string>>;

interface ExtraHeaders {
	readonly directory: string;
	readonly file: string;
	readonly values: readonly string[];
}

function accessHeaders(env: NodeJS.ProcessEnv): RequestHeaders {
	const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
	return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {};
}

async function withExtraHeaders<T>(
	headers: RequestHeaders,
	use: (extra: ExtraHeaders | undefined) => Promise<T>
): Promise<T> {
	const values = Object.values(headers);
	if (values.length === 0) return use(undefined);
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-headers-'));
	const remove = () => fs.rmSync(directory, { recursive: true, force: true });
	const stop = (signal: NodeJS.Signals) => {
		remove();
		process.exit(128 + os.constants.signals[signal]);
	};
	process.once('SIGTERM', stop).once('SIGINT', stop);
	try {
		const file = path.join(directory, 'headers.json');
		fs.writeFileSync(file, JSON.stringify(headers), { mode: 0o600 });
		return await use({ directory, file, values });
	} finally {
		process.off('SIGTERM', stop).off('SIGINT', stop);
		remove();
	}
}

function moveScrubbed(names: readonly string[], extra: ExtraHeaders, outDir: string) {
	const secrets = extra.values.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
	for (const name of names) {
		const raw = path.join(extra.directory, name);
		if (!fs.existsSync(raw)) continue;
		const text = fs.readFileSync(raw, 'utf8');
		fs.rmSync(raw);
		fs.writeFileSync(
			path.join(outDir, name),
			secrets.reduce((out, secret) => out.replaceAll(secret, '[redacted]'), text)
		);
	}
}

interface AttemptResult {
	readonly status: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly error?: Error;
}

function runLighthouse(args: readonly string[], timeoutMs: number): Promise<AttemptResult> {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, args, {
			env: { ...process.env, ...LIGHTHOUSE_ENV },
			stdio: ['ignore', 'inherit', 'inherit']
		});
		const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
		child.once('error', (error) => {
			clearTimeout(timer);
			resolve({ status: null, signal: null, error });
		});
		child.once('exit', (status, signal) => {
			clearTimeout(timer);
			resolve({ status, signal });
		});
	});
}

export const lighthouseArgs = (
	url: string,
	formFactor: FormFactor,
	outputPath: string,
	extraHeadersFile?: string
) => [
	'x',
	LIGHTHOUSE,
	url,
	...FORM_FACTORS[formFactor],
	`--blank-page=${versionUrl(url).href}`,
	'--only-categories=performance',
	'--output=json',
	'--output=html',
	`--output-path=${outputPath}`,
	`--chrome-flags=${CHROME_FLAGS.join(' ')}`,
	...(extraHeadersFile ? [`--extra-headers=${extraHeadersFile}`] : []),
	'--quiet'
];

async function audit(
	url: string,
	formFactor: FormFactor,
	run: number,
	outDir: string,
	deadline: number,
	extra: ExtraHeaders | undefined
): Promise<Sample> {
	for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
		const remaining = deadline - Date.now();
		if (remaining < MIN_ATTEMPT_MS)
			throw new Error(`deadline reached before ${formFactor} run ${run}, attempt ${attempt}`);
		const name = `${formFactor}-${run}-${attempt}`;
		const outputs = [`${name}.report.json`, `${name}.report.html`];
		for (const directory of [outDir, extra?.directory].filter((each) => each !== undefined))
			for (const output of outputs) fs.rmSync(path.join(directory, output), { force: true });
		const result = await runLighthouse(
			lighthouseArgs(url, formFactor, path.join(extra?.directory ?? outDir, name), extra?.file),
			Math.min(ATTEMPT_MS, remaining)
		);
		if (extra) moveScrubbed(outputs, extra, outDir);
		const report = path.join(outDir, outputs[0]!);
		const sample = fs.existsSync(report) ? readSample(report, url) : 'no report';
		const outcome =
			result.status === 0
				? sample
				: `exit ${result.status ?? result.signal ?? result.error?.message}${typeof sample === 'string' ? `, ${sample}` : ''}`;
		if (typeof outcome !== 'string') return outcome;
		console.warn(`[lighthouse-budget] ${formFactor} run ${run}, attempt ${attempt}: ${outcome}`);
	}
	throw new Error(`${formFactor} run ${run} failed ${ATTEMPTS} times`);
}

function table(formFactor: FormFactor, samples: readonly Sample[], budget: FormFactorBudget) {
	const measured = summarize(samples);
	const runs = samples.map(({ score }) => score).join(', ');
	return [
		`| ${formFactor} | median | runs | budget |`,
		'| --- | --- | --- | --- |',
		`| Score | ${measured.score} | ${runs} | >= ${budget.minScore} |`,
		...METRIC_IDS.map((id) => {
			const runs = samples.map(({ metrics }) => plain(id, metrics[id])).join(', ');
			return `| ${METRICS[id].label} | ${format(id, measured.metrics[id])} | ${runs} | <= ${format(id, budget.max[id])} |`;
		})
	].join('\n');
}

function publish(markdown: string, description: string) {
	console.log(markdown);
	if (process.env.GITHUB_STEP_SUMMARY)
		fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
	if (process.env.GITHUB_OUTPUT)
		fs.appendFileSync(process.env.GITHUB_OUTPUT, `description=${description.slice(0, 140)}\n`);
}

function readChangedFiles(file: string): string[] {
	const files: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
	if (!Array.isArray(files) || !files.every((name) => typeof name === 'string'))
		throw new Error(`${file} must hold a JSON array of file names`);
	return files;
}

async function servedVersion(origin: string, headers: RequestHeaders): Promise<unknown> {
	const url = versionUrl(origin);
	const response = await fetch(url, {
		redirect: 'error',
		headers,
		signal: AbortSignal.timeout(20_000)
	});
	if (!response.ok) throw new Error(`${url.href} returned ${await httpFailure(response)}`);
	const body: unknown = await response.json();
	return typeof body === 'object' && body !== null && 'version' in body ? body.version : undefined;
}

export interface WarmGate {
	answers: number;
	ttfbMs: number;
	timeoutMs: number;
	pauseMs: number;
}

/**
 * The preview Worker answers slowly for about a minute after a build, and the
 * desktop Speed Index rises with the server response time. The audit starts
 * once `answers` probes in a row got their headers within `ttfbMs`.
 */
export const WARM_GATE: WarmGate = { answers: 5, ttfbMs: 300, timeoutMs: 240_000, pauseMs: 500 };

export type WarmUp = { warm: true; probes: number } | { warm: false; probes: number; last: number };

/** Probes until the gate opens or `timeoutMs` has passed; a probe gets the time left and returns milliseconds to the headers. */
export async function waitForWarmServer(
	probe: (timeLeftMs: number) => Promise<number>,
	gate: WarmGate = WARM_GATE,
	clock: { now: () => number; sleep: (ms: number) => Promise<void> } = {
		now: Date.now,
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
	}
): Promise<WarmUp> {
	const deadline = clock.now() + gate.timeoutMs;
	let fastInRow = 0;
	for (let probes = 1; ; probes++) {
		const ms = await probe(deadline - clock.now());
		if (clock.now() > deadline) return { warm: false, probes, last: ms };
		fastInRow = ms < gate.ttfbMs ? fastInRow + 1 : 0;
		if (fastInRow === gate.answers) return { warm: true, probes };
		if (clock.now() + gate.pauseMs >= deadline) return { warm: false, probes, last: ms };
		await clock.sleep(gate.pauseMs);
	}
}

/** Milliseconds until the headers of `url` arrive on a new connection, or Infinity for a failed request. */
async function timeToHeaders(
	url: string,
	timeoutMs: number,
	headers: RequestHeaders
): Promise<number> {
	const started = performance.now();
	try {
		const response = await fetch(url, {
			keepalive: false,
			redirect: 'error',
			headers,
			signal: AbortSignal.timeout(Math.min(10_000, Math.max(1, timeoutMs)))
		});
		const ms = performance.now() - started;
		await response.body?.cancel();
		return response.ok ? ms : Number.POSITIVE_INFINITY;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

async function main(): Promise<{ markdown: string; description: string; passed: boolean }> {
	const { values } = parseArgs({
		options: {
			url: { type: 'string' },
			'expect-sha': { type: 'string' },
			runs: { type: 'string', default: '5' },
			out: { type: 'string', default: 'lighthouse-reports' },
			'changed-files': { type: 'string' },
			unavailable: { type: 'string' },
			'deadline-minutes': { type: 'string', default: '13' }
		}
	});
	const minutes = Number(values['deadline-minutes']);
	if (!(minutes > 0)) throw new Error('--deadline-minutes must be a positive number');
	const deadline = Date.now() + minutes * 60_000;
	if (values['changed-files'] !== undefined) {
		const files = readChangedFiles(values['changed-files']);
		if (!canChangeLanding(files))
			return {
				markdown: `Lighthouse skipped: none of the ${files.length} changed files can change ${PAGE}.`,
				description: `Skipped (${files.length} changed files cannot change ${PAGE})`,
				passed: true
			};
	}
	if (values.unavailable !== undefined) throw new Error(`no audit target: ${values.unavailable}`);
	if (!values.url) throw new Error('Missing --url');
	const runs = Number(values.runs);
	if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');
	const url = new URL(PAGE, values.url).href;
	const access = accessHeaders(process.env);
	const requestHeaders = { 'cache-control': 'no-cache', ...access };
	if (values['expect-sha'] !== undefined) {
		const served = await servedVersion(values.url, requestHeaders);
		if (served !== values['expect-sha'])
			throw new Error(
				`${values.url} serves ${JSON.stringify(served)}, not ${values['expect-sha']}`
			);
	}
	const warmUp = await waitForWarmServer((timeLeftMs) =>
		timeToHeaders(url, timeLeftMs, requestHeaders)
	);
	if (!warmUp.warm) {
		const last = Number.isFinite(warmUp.last)
			? `${Math.round(warmUp.last)} ms`
			: 'a failed request';
		const reason = `no ${WARM_GATE.answers} answers in a row under ${WARM_GATE.ttfbMs} ms in ${WARM_GATE.timeoutMs / 60_000} min (${warmUp.probes} probes, last ${last})`;
		return {
			markdown: `Lighthouse did not run, infra unavailable: ${url} got ${reason}. Rerun the job.`,
			description: `Infra unavailable: ${reason}`,
			passed: false
		};
	}
	console.log(`[lighthouse-budget] ${url} answered warm after ${warmUp.probes} probes`);
	const budget: LighthouseBudget = JSON.parse(
		fs.readFileSync(path.join(import.meta.dirname, '..', BUDGET_FILE), 'utf8')
	);
	fs.mkdirSync(values.out, { recursive: true });

	const results = await withExtraHeaders(access, async (extra) => {
		const measuredForms = [];
		for (const formFactor of Object.keys(FORM_FACTORS) as FormFactor[]) {
			const samples: Sample[] = [];
			for (let run = 1; run <= runs; run++)
				samples.push(await audit(url, formFactor, run, values.out, deadline, extra));
			const measured = summarize(samples);
			measuredForms.push({
				formFactor,
				measured,
				failures: breaches(measured, budget[formFactor]),
				markdown: table(formFactor, samples, budget[formFactor])
			});
		}
		return measuredForms;
	});

	const failures = results.flatMap(({ formFactor, failures }) =>
		failures.map((failure) => `${formFactor} ${failure}`)
	);
	const medians = results
		.map(
			({ formFactor, measured }) =>
				`${formFactor} ${measured.score} FCP ${plain('first-contentful-paint', measured.metrics['first-contentful-paint'])} LCP ${plain('largest-contentful-paint', measured.metrics['largest-contentful-paint'])}`
		)
		.join(', ');
	const verdict = failures.length > 0 ? `Over budget: ${failures.join('; ')}` : medians;
	return {
		markdown: [
			`Lighthouse ${url}, median of ${runs} runs per form factor`,
			...results.map(({ markdown }) => markdown),
			failures.length > 0 ? verdict : `Within ${BUDGET_FILE}.`
		].join('\n\n'),
		description: verdict,
		passed: failures.length === 0
	};
}

if (import.meta.main) {
	const outcome = await main().catch((error: Error) => ({
		markdown: `Lighthouse audit failed: ${error.message}`,
		description: `Audit failed: ${error.message}`,
		passed: false
	}));
	publish(outcome.markdown, outcome.description);
	process.exit(outcome.passed ? 0 : 1);
}
