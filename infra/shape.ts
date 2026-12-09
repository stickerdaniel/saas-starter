import { appendFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { WEB_ROOT } from './app.ts';
import {
	readExit,
	readRunLogs,
	readState,
	readText,
	record,
	runLogDirs,
	verdicts,
	type RunLog,
	type Text,
	type Verdict
} from './diagnostics.ts';
import { required } from './inputs.ts';
import { CLOUDFLARE_API, isRecord } from './probe.ts';
import { PRODUCT } from './product.ts';
import { getJson } from './rehearsal.ts';

export const WORKER_SIZE_LIMIT = 67_108_864;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ASSETS = 2_000;
const FETCH_BATCH = 16;
const ASSET_ROOT = '/_app/immutable/';
const TOKEN_BINDING = 'SENTRY_AUTH_TOKEN';

const SENTRY_UPLOADED = '[sentry-vite-plugin] Info: Successfully uploaded source maps to Sentry';
const BUILD_OUTPUT_PASSED = /\[check-build-output\] Prerendered output passed\.$/;
const BUNDLE_BUDGET_PASSED = /\[check-bundle-budget\] \d+ routes /;
const UPLOADING_WORKER = /Uploading worker \((\d+\.\d{2} [KM]B)\) \.\.\./g;
const TOTAL_UPLOAD = /Total Upload: .*$/m;
const SSR_MARKER = /<link rel="canonical" href="https?:\/\/[^"]+"/;
const DSN_KEY = /https:\/\/([0-9a-f]{32})@/g;
const PUBLIC_KEY = /^[0-9a-f]{32}$/;
const ASSET_REFERENCE = /["'`]((?:\.{1,2})?\/[^"'`\s]*?\.js)["'`]/g;

const LINES = {
	'deploy-exit': ['Stack deploy exited 0'],
	'sentry-upload-ran': [
		'Stack log: Sentry uploaded source maps',
		'Uploaded output holds no .map file'
	],
	'guards-before-worker-upload': ['Stack log: postbuild passed before Uploading worker'],
	ssr: [
		'/en serves server-rendered HTML',
		'/en serves Markdown to Accept: text/markdown',
		'HTTP check passed'
	],
	'sentry-baked': ['Served client assets carry only the shape DSN key'],
	'size-limit': [
		'Worker modules below 67,108,864 bytes',
		'Uploading worker matches the module bytes'
	],
	'token-absent': [
		'Token absent: stack output',
		'Token absent: step outputs',
		'Token absent: step summary',
		'Token absent: Alchemy run logs',
		'Token absent: Alchemy state',
		`Worker binds no ${TOKEN_BINDING}`
	],
	probe: ['Probe passed']
} as const;

interface File {
	readonly name: string;
	readonly size: number;
}

type Tree = readonly File[] | null;

export interface Stack {
	readonly exit: number | null;
	readonly log: Text;
	readonly token: string;
	readonly output: Text;
	readonly summary: Text;
	readonly runLogs: readonly RunLog[] | null;
	readonly assets: Tree;
	readonly modules: Tree;
}

interface Page {
	readonly status: number;
	readonly type: string;
	readonly vary: string;
	readonly body: string;
}

export interface Served {
	readonly html: Page | null;
	readonly markdown: Page | null;
	readonly assets: readonly string[] | null;
	readonly dsn: string | undefined;
	readonly probeExit: number | null;
	readonly httpExit: number | null;
}

export interface Leftovers {
	readonly token: string;
	readonly runLogs: readonly RunLog[] | null;
	readonly state: Text;
	readonly bindings: readonly string[] | null;
}

interface OldSize {
	readonly totalUpload: string;
	readonly bytes: number;
}

const logLines = (log: string) =>
	log.split('\n').map((raw) => stripVTControlCharacters(raw).trimEnd());

const holds = (text: string, secret: string) =>
	text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1));

const absent = (text: Text, secret: string) =>
	secret !== '' && text !== null && text !== '' && !holds(text, secret);

const sentryUploaded = (log: Text) =>
	log !== null && logLines(log).some((line) => line.includes(SENTRY_UPLOADED));

function guardsBeforeUpload(log: Text): boolean {
	if (log === null) return false;
	const lines = logLines(log);
	const first = (pattern: RegExp) => lines.findIndex((line) => pattern.test(line));
	const output = first(BUILD_OUTPUT_PASSED);
	const budget = first(BUNDLE_BUDGET_PASSED);
	const upload = first(new RegExp(UPLOADING_WORKER.source));
	return output >= 0 && budget > output && upload > budget;
}

const mapFree = (tree: Tree) =>
	tree !== null && tree.length > 0 && tree.every((file) => !file.name.endsWith('.map'));

const moduleBytes = (tree: Tree) =>
	tree === null || tree.length === 0
		? null
		: tree.filter((file) => !file.name.endsWith('.map')).reduce((sum, file) => sum + file.size, 0);

export function formatUploadSize(bytes: number): string {
	const kilobytes = bytes / 1024;
	return kilobytes > 1024 ? `${(kilobytes / 1024).toFixed(2)} MB` : `${kilobytes.toFixed(2)} KB`;
}

const uploadSizes = (texts: readonly Text[]) =>
	texts.flatMap((text) =>
		text === null
			? []
			: [...stripVTControlCharacters(text).matchAll(UPLOADING_WORKER)].map(([, size]) => size)
	);

function publicKey(dsn: string | undefined): string | undefined {
	try {
		const key = new URL(dsn ?? '').username;
		return PUBLIC_KEY.test(key) ? key : undefined;
	} catch {
		return undefined;
	}
}

function onlyKey(assets: readonly string[] | null, key: string | undefined): boolean {
	if (assets === null || key === undefined) return false;
	const keys = assets.flatMap((text) => [...text.matchAll(DSN_KEY)].map(([, found]) => found));
	return keys.length > 0 && keys.every((found) => found === key);
}

const serverRendered = (page: Page | null) =>
	page !== null &&
	page.status === 200 &&
	page.type.toLowerCase().startsWith('text/html') &&
	SSR_MARKER.test(page.body);

const negotiatedMarkdown = (page: Page | null) =>
	page !== null &&
	page.status === 200 &&
	page.type.toLowerCase().startsWith('text/markdown') &&
	page.vary.split(',').some((name) => name.trim().toLowerCase() === 'accept');

export const checks = {
	stack: (stack: Stack) => {
		const bytes = moduleBytes(stack.modules);
		const sizes = uploadSizes([stack.log, ...(stack.runLogs ?? []).map((log) => log.text)]);
		return verdicts(
			[
				...LINES['deploy-exit'],
				...LINES['sentry-upload-ran'],
				...LINES['guards-before-worker-upload'],
				...LINES['size-limit'],
				'Token absent: stack output',
				'Token absent: step outputs',
				'Token absent: step summary'
			] as const,
			[
				stack.exit === 0,
				sentryUploaded(stack.log),
				mapFree(stack.assets) && mapFree(stack.modules),
				guardsBeforeUpload(stack.log),
				bytes !== null && bytes > 0 && bytes < WORKER_SIZE_LIMIT,
				bytes !== null &&
					sizes.length > 0 &&
					sizes.every((size) => size === formatUploadSize(bytes)),
				absent(stack.log, stack.token),
				absent(stack.output, stack.token),
				absent(stack.summary, stack.token)
			]
		);
	},
	served: (served: Served) =>
		verdicts([...LINES.ssr, ...LINES['sentry-baked'], ...LINES.probe] as const, [
			serverRendered(served.html),
			negotiatedMarkdown(served.markdown),
			served.httpExit === 0,
			onlyKey(served.assets, publicKey(served.dsn)),
			served.probeExit === 0
		]),
	leftovers: (leftovers: Leftovers) =>
		verdicts(
			[
				'Token absent: Alchemy run logs',
				'Token absent: Alchemy state',
				`Worker binds no ${TOKEN_BINDING}`
			] as const,
			[
				leftovers.runLogs !== null &&
					leftovers.runLogs.every((log) => absent(log.text, leftovers.token)),
				absent(leftovers.state, leftovers.token),
				leftovers.bindings !== null &&
					leftovers.bindings.length > 0 &&
					!leftovers.bindings.includes(TOKEN_BINDING)
			]
		)
};

export function oldSize(log: Text, tree: Tree): OldSize | null {
	const totalUpload = log === null ? undefined : TOTAL_UPLOAD.exec(stripVTControlCharacters(log));
	const bytes = moduleBytes(
		tree?.filter((file) => path.basename(file.name) !== 'README.md') ?? null
	);
	return totalUpload && bytes !== null ? { totalUpload: totalUpload[0].trim(), bytes } : null;
}

export function summary(
	recorded: readonly Verdict[],
	old: OldSize | null,
	stackBytes: number | null
): { readonly text: string; readonly passed: boolean } {
	const results = new Map(recorded.map((verdict) => [verdict.name, verdict.passed]));
	const rows = Object.entries(LINES).map(([line, conditions]) => ({
		line,
		passed: conditions.every((condition) => results.get(condition) === true)
	}));
	const sizeOld = old === null ? 'unreadable' : `${old.totalUpload}; ${old.bytes} bytes`;
	const sizeStack = stackBytes === null ? 'unreadable' : `${stackBytes} bytes`;
	return {
		passed: rows.every((row) => row.passed),
		text: [
			'## Shape rehearsal',
			'',
			'| Line | Result |',
			'| --- | --- |',
			...rows.flatMap((row) => [
				`| ${row.line} | ${row.passed ? 'PASS' : 'FAIL'} |`,
				...(row.line === 'size-limit'
					? [`| size-stack | ${sizeStack} |`, `| size-old | ${sizeOld} |`]
					: [])
			]),
			''
		].join('\n')
	};
}

function readTree(dir: string): Tree {
	try {
		return readdirSync(dir, { recursive: true, encoding: 'utf8' }).flatMap((name) => {
			const stat = statSync(path.join(dir, name));
			return stat.isFile() ? [{ name, size: stat.size }] : [];
		});
	} catch {
		return null;
	}
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const request = (fetch: Fetch, url: string, accept: string) =>
	fetch(url, {
		headers: { accept, 'cache-control': 'no-cache' },
		redirect: 'manual',
		keepalive: false,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});

async function page(fetch: Fetch, url: string, accept: string): Promise<Page | null> {
	try {
		const response = await request(fetch, url, accept);
		return {
			status: response.status,
			type: response.headers.get('content-type') ?? '',
			vary: response.headers.get('vary') ?? '',
			body: await response.text()
		};
	} catch {
		return null;
	}
}

function assetUrls(text: string, base: string, origin: string): string[] {
	return [...text.matchAll(ASSET_REFERENCE)].flatMap(([, reference]) => {
		const url = URL.parse(reference ?? '', base);
		return url !== null && url.origin === origin && url.pathname.startsWith(ASSET_ROOT)
			? [url.href]
			: [];
	});
}

export async function servedAssets(
	html: string,
	pageUrl: string,
	fetch: Fetch
): Promise<readonly string[] | null> {
	const origin = new URL(pageUrl).origin;
	const seen = new Set<string>();
	const texts = [html];
	let next = assetUrls(html, pageUrl, origin);
	while (next.length > 0) {
		const batch = [...new Set(next)].filter((url) => !seen.has(url));
		if (seen.size + batch.length > MAX_ASSETS) return null;
		for (const url of batch) seen.add(url);
		const fetched: Array<readonly [string, string]> = [];
		for (let start = 0; start < batch.length; start += FETCH_BATCH) {
			const bodies = await Promise.all(
				batch.slice(start, start + FETCH_BATCH).map(async (url) => {
					const response = await request(fetch, url, '*/*').catch(() => undefined);
					if (response?.status !== 200) {
						await response?.body?.cancel();
						return undefined;
					}
					return [url, await response.text()] as const;
				})
			);
			for (const body of bodies) {
				if (body === undefined) return null;
				fetched.push(body);
			}
		}
		texts.push(...fetched.map(([, body]) => body));
		next = fetched.flatMap(([url, body]) => assetUrls(body, url, origin));
	}
	return seen.size > 0 ? texts : null;
}

function bindingNames(settings: unknown): string[] | null {
	const result = isRecord(settings) ? settings.result : undefined;
	const bindings = isRecord(result) ? result.bindings : undefined;
	if (!Array.isArray(bindings)) return null;
	return bindings.flatMap((binding: unknown) =>
		isRecord(binding) && typeof binding.name === 'string' ? [binding.name] : []
	);
}

async function workerBindings(env: NodeJS.ProcessEnv): Promise<string[] | null> {
	try {
		return bindingNames(
			await getJson(
				`${CLOUDFLARE_API}/accounts/${required(env, 'CLOUDFLARE_ACCOUNT_ID')}/workers/scripts/${PRODUCT.name}/settings`,
				required(env, 'CLOUDFLARE_API_TOKEN'),
				'Cloudflare'
			)
		);
	} catch {
		return null;
	}
}

const readOld = (dir: string) =>
	oldSize(readText(path.join(dir, 'old.log')), readTree(path.join(dir, 'old')));

async function phase(
	name: string,
	dir: string,
	origin: string | undefined,
	env: NodeJS.ProcessEnv
): Promise<readonly Verdict[]> {
	switch (name) {
		case 'stack':
			return checks.stack({
				exit: readExit(path.join(dir, 'deploy.exit')),
				log: readText(path.join(dir, 'stack.log')),
				token: env.SENTRY_AUTH_TOKEN ?? '',
				output: env.GITHUB_OUTPUT ? readText(env.GITHUB_OUTPUT) : null,
				summary: env.GITHUB_STEP_SUMMARY ? readText(env.GITHUB_STEP_SUMMARY) : null,
				runLogs: readRunLogs(runLogDirs(env)),
				assets: readTree(path.join(WEB_ROOT, '.svelte-kit/cloudflare')),
				modules: readTree(path.join(WEB_ROOT, 'dist/server'))
			});
		case 'serve': {
			if (!origin) throw new Error('--origin is required.');
			const pageUrl = new URL('/en', origin).href;
			const html = await page(fetch, pageUrl, 'text/html');
			const assets = html?.status === 200 ? await servedAssets(html.body, pageUrl, fetch) : null;
			console.log(`Scanned ${assets === null ? 'no' : assets.length - 1} client assets`);
			return checks.served({
				html,
				markdown: await page(fetch, pageUrl, 'text/markdown'),
				assets,
				dsn: env.PUBLIC_SENTRY_DSN,
				probeExit: readExit(path.join(dir, 'probe.exit')),
				httpExit: readExit(path.join(dir, 'http.exit'))
			});
		}
		case 'token': {
			const { SENTRY_AUTH_TOKEN: token = '', ...rest } = env;
			const state = await readState(rest, path.join(dir, 'state.json'));
			return checks.leftovers({
				token,
				runLogs: readRunLogs(runLogDirs(rest)),
				state,
				bindings: await workerBindings(rest)
			});
		}
		default:
			throw new Error('Pass one of old, stack, serve, token and summary.');
	}
}

async function main(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
	const { positionals, values } = parseArgs({
		args: [...args],
		options: { dir: { type: 'string' }, origin: { type: 'string' } },
		strict: true,
		allowPositionals: true
	});
	const dir = values.dir;
	if (!dir) throw new Error('--dir is required.');
	const command = positionals[0] ?? '';
	if (command === 'old') {
		const old = readOld(dir);
		console.log(
			old === null ? 'Old path: unreadable' : `Old path: ${old.totalUpload}; ${old.bytes} bytes`
		);
		return old === null ? 1 : 0;
	}
	if (command === 'summary') {
		const recorded = (readText(path.join(dir, 'verdicts.jsonl')) ?? '')
			.split('\n')
			.filter((line) => line !== '')
			.map((line) => JSON.parse(line) as Verdict);
		const { text, passed } = summary(
			recorded,
			readOld(dir),
			moduleBytes(readTree(path.join(WEB_ROOT, 'dist/server')))
		);
		console.log(text);
		if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
		return passed ? 0 : 1;
	}
	return record(dir, await phase(command, dir, values.origin, env)) ? 0 : 1;
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), process.env).catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	});
}
