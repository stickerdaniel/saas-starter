import { describe, expect, it } from 'bun:test';
import { WORKER_SIZE_LIMIT } from './app.ts';
import {
	checks,
	formatUploadSize,
	oldSize,
	servedAssets,
	summary,
	type Leftovers,
	type Served,
	type Stack
} from './shape.ts';

const DASH = String.fromCodePoint(0x2014);
const TOKEN = `sntrys_${'eyJpYXQiOjE3NjUyNTQ0MDB9'}_${'q'.repeat(43)}`;
const KEY = 'a1'.repeat(16);
const FOREIGN_KEY = 'b2'.repeat(16);
const DSN = `https://${KEY}@o4508000000000000.ingest.us.sentry.io/4508000000000001`;
const ORIGIN = 'https://saas-starter.zone.workers.dev';

const PRETTY_LINES = `
import { prettyLine } from './node_modules/alchemy/src/Util/ConsoleSink.ts';
for (const [resource, text] of JSON.parse(await Bun.stdin.text()))
	console.log(prettyLine({ date: new Date(0), level: 'Info', text, resource, colors: true }));
`;

const alchemyLines = (lines: ReadonlyArray<readonly [string, string]>) =>
	Bun.spawnSync([process.execPath, '-e', PRETTY_LINES], {
		cwd: import.meta.dirname,
		stdin: Buffer.from(JSON.stringify(lines))
	}).stdout.toString();

const MODULES = [
	{ name: 'index.js', size: 5_000_000 },
	{ name: 'chunks/server.js', size: 474_971 }
];
const MODULE_SIZE = '5.22 MB';

const BUILD = [
	['Web', 'vite v8.4.1 building ssr environment for production...'],
	['Web', '[sentry-vite-plugin] Info: Successfully uploaded source maps to Sentry'],
	['Web', '$ bun scripts/check-build-output.ts && bun scripts/check-bundle-budget.ts'],
	['Web', '[check-build-output] Prerendered output passed.'],
	['Web', '[check-bundle-budget] 28 routes and 4 lazy chunk(s) within bundle-budget.json.']
] as const;

const settled = (size = MODULE_SIZE) =>
	[['Web', `updated ${DASH} Uploading worker (${size}) ... (1m 3s)`]] as const;

const STACK_LOG = alchemyLines([...BUILD, ...settled()]);

const deployLog = (message: string) =>
	`${JSON.stringify({
		time: 0,
		level: 'info',
		kind: 'event',
		process: 'cli',
		scope: 'project',
		trace: { traceId: '0'.repeat(32), spanId: '0'.repeat(16) },
		attributes: {},
		data: { type: 'apply.resource.note', fqn: 'Web', id: 'Web', message, kind: 'status' }
	})}\n`;

const stack = (overrides: Partial<Stack> = {}): Stack => ({
	exit: 0,
	log: STACK_LOG,
	token: TOKEN,
	output: 'attempted=true\n',
	summary: 'Stack deploy with the production feature set.\n',
	runLogs: [{ project: true, text: deployLog(`Uploading worker (${MODULE_SIZE}) ...`) }],
	assets: [
		{ name: '_app/immutable/entry/start.js', size: 120 },
		{ name: '_headers', size: 80 }
	],
	modules: MODULES,
	...overrides
});

const failing = (verdicts: ReadonlyArray<{ name: string; passed: boolean }>) =>
	verdicts.filter((verdict) => !verdict.passed).map((verdict) => verdict.name);

describe('stack deploy', () => {
	it('passes a deploy that uploaded source maps, ran the guards first and kept the token out', () => {
		expect(failing(checks.stack(stack()))).toEqual([]);
	});

	it('fails when the guards end after the Worker upload', () => {
		const late = alchemyLines([BUILD[0], BUILD[1], ...settled(), BUILD[2], BUILD[3], BUILD[4]]);
		expect(failing(checks.stack(stack({ log: late })))).toEqual([
			'Stack log: postbuild passed before Uploading worker'
		]);
		const swapped = alchemyLines([BUILD[0], BUILD[1], BUILD[4], BUILD[3], ...settled()]);
		expect(failing(checks.stack(stack({ log: swapped })))).toEqual([
			'Stack log: postbuild passed before Uploading worker'
		]);
	});

	it('fails without the Sentry success line or with a map in the upload', () => {
		const silent = alchemyLines([BUILD[0], BUILD[2], BUILD[3], BUILD[4], ...settled()]);
		expect(failing(checks.stack(stack({ log: silent })))).toEqual([
			'Stack log: Sentry uploaded source maps'
		]);
		expect(
			failing(
				checks.stack(stack({ assets: [{ name: '_app/immutable/entry/start.js.map', size: 9 }] }))
			)
		).toEqual(['Uploaded output holds no .map file']);
	});

	it('fails a Worker over the size limit', () => {
		const modules = [{ name: 'index.js', size: WORKER_SIZE_LIMIT }];
		const size = formatUploadSize(WORKER_SIZE_LIMIT);
		expect(
			failing(
				checks.stack(
					stack({
						modules,
						log: alchemyLines([...BUILD, ...settled(size)]),
						runLogs: [{ project: true, text: deployLog(`Uploading worker (${size}) ...`) }]
					})
				)
			)
		).toEqual(['Worker modules below 67,108,864 bytes']);
	});

	it('fails when the Uploading worker size differs from the module bytes or is missing', () => {
		expect(
			failing(checks.stack(stack({ log: alchemyLines([...BUILD, ...settled('5.21 MB')]) })))
		).toEqual(['Uploading worker matches the module bytes']);
		expect(failing(checks.stack(stack({ log: alchemyLines(BUILD), runLogs: [] })))).toEqual([
			'Stack log: postbuild passed before Uploading worker',
			'Uploading worker matches the module bytes'
		]);
	});

	it('finds the token in any step channel', () => {
		expect(
			failing(
				checks.stack(
					stack({
						log: `${STACK_LOG}${TOKEN}\n`,
						output: `attempted=true\nleak=${TOKEN}\n`,
						summary: `| ${JSON.stringify(TOKEN).slice(1, -1)} |`
					})
				)
			)
		).toEqual([
			'Token absent: stack output',
			'Token absent: step outputs',
			'Token absent: step summary'
		]);
	});

	it('fails on empty or unreadable input', () => {
		expect(
			failing(
				checks.stack({
					exit: null,
					log: null,
					token: '',
					output: null,
					summary: '',
					runLogs: null,
					assets: null,
					modules: []
				})
			)
		).toHaveLength(9);
		expect(failing(checks.stack(stack({ token: '' })))).toEqual([
			'Token absent: stack output',
			'Token absent: step outputs',
			'Token absent: step summary'
		]);
	});
});

const page = (body: string, type = 'text/html; charset=utf-8', vary = 'Accept-Encoding') => ({
	status: 200,
	type,
	vary,
	body
});

const SSR_HTML = `<!doctype html><html lang="en"><head><link rel="canonical" href="${ORIGIN}/en"/></head><body><div style="display: contents"><!--[--><h1>Ship</h1><!--]--></div></body></html>`;

const served = (overrides: Partial<Served> = {}): Served => ({
	html: page(SSR_HTML),
	markdown: page('# Ship', 'text/markdown; charset=utf-8', 'Accept, Accept-Encoding'),
	assets: [
		SSR_HTML,
		`var t=\`https://prerender-placeholder.convex.cloud\`,n=\`${DSN}\`;export{n as a,t};`
	],
	dsn: DSN,
	probeExit: 0,
	httpExit: 0,
	...overrides
});

describe('served pages', () => {
	it('passes when every DSN in the client assets carries the shape key', () => {
		expect(failing(checks.served(served()))).toEqual([]);
	});

	it('fails on a foreign key or no DSN at all', () => {
		const foreign = `var n=\`https://${FOREIGN_KEY}@o1.ingest.us.sentry.io/2\`;`;
		expect(
			failing(checks.served(served({ assets: [...(served().assets ?? []), foreign] })))
		).toEqual(['Served client assets carry only the shape DSN key']);
		expect(failing(checks.served(served({ assets: [SSR_HTML] })))).toEqual([
			'Served client assets carry only the shape DSN key'
		]);
		expect(failing(checks.served(served({ assets: null, dsn: undefined })))).toEqual([
			'Served client assets carry only the shape DSN key'
		]);
	});

	it('fails a client-only shell and Markdown without Vary: Accept', () => {
		const shell = page(
			'<!doctype html><html><head></head><body><div style="display: contents"></div></body></html>'
		);
		expect(
			failing(
				checks.served(
					served({ html: shell, markdown: page('# Ship', 'text/markdown', 'Accept-Encoding') })
				)
			)
		).toEqual(['/en serves server-rendered HTML', '/en serves Markdown to Accept: text/markdown']);
	});

	it('fails when the probe or the HTTP check did not pass', () => {
		expect(
			failing(checks.served(served({ html: null, markdown: null, probeExit: 1, httpExit: null })))
		).toEqual([
			'/en serves server-rendered HTML',
			'/en serves Markdown to Accept: text/markdown',
			'HTTP check passed',
			'Probe passed'
		]);
	});
});

describe('served client assets', () => {
	const files: Record<string, string> = {
		'/_app/immutable/entry/start.Cq1.js': 'export{s as start}from"../chunks/Bz1.js";',
		'/_app/immutable/entry/app.Dx2.js':
			'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["../nodes/0.Bn3.js","../chunks/Bz1.js"])))=>i.map(i=>d[i]);',
		'/_app/immutable/nodes/0.Bn3.js': 'const l=()=>import(`../chunks/Sentry.Ab4.js`);',
		'/_app/immutable/chunks/Bz1.js': 'export const s=1;',
		'/_app/immutable/chunks/Sentry.Ab4.js': `var n=\`${DSN}\`;export{n as a};`
	};
	const html = `<link rel="modulepreload" href="./_app/immutable/entry/start.Cq1.js"><script>Promise.all([import("./_app/immutable/entry/start.Cq1.js"),import("./_app/immutable/entry/app.Dx2.js")])</script><script src="https://cdn.example.com/x.js"></script>`;
	const fetchFrom =
		(served: Record<string, string>) =>
		async (url: string): Promise<Response> => {
			const { origin, pathname } = new URL(url);
			const body = origin === ORIGIN ? served[pathname] : undefined;
			return body === undefined ? new Response('', { status: 404 }) : new Response(body);
		};

	it('follows imports and preload maps to the lazily loaded chunk', async () => {
		const texts = await servedAssets(html, `${ORIGIN}/en`, fetchFrom(files));
		expect(texts).toHaveLength(6);
		expect(checks.served(served({ assets: texts })).every((verdict) => verdict.passed)).toBe(true);
	});

	it('fails when a referenced asset is missing or nothing is referenced', async () => {
		const { ['/_app/immutable/chunks/Sentry.Ab4.js']: _, ...withoutSentry } = files;
		expect(await servedAssets(html, `${ORIGIN}/en`, fetchFrom(withoutSentry))).toBeNull();
		expect(await servedAssets('<html></html>', `${ORIGIN}/en`, fetchFrom(files))).toBeNull();
	});
});

const leftovers = (overrides: Partial<Leftovers> = {}): Leftovers => ({
	token: TOKEN,
	runLogs: [{ project: true, text: deployLog(`Uploading worker (${MODULE_SIZE}) ...`) }],
	state: JSON.stringify({ 'SaasStarter/prod/Web': { status: 'updated' } }),
	bindings: ['ASSETS', 'PUBLIC_SENTRY_DSN', '__VARLOCK_ENV'],
	...overrides
});

describe('token leftovers', () => {
	it('passes when logs, state and bindings hold no token', () => {
		expect(failing(checks.leftovers(leftovers()))).toEqual([]);
	});

	it('finds the token in run logs, state or a binding name', () => {
		expect(
			failing(
				checks.leftovers(
					leftovers({
						runLogs: [
							{ project: true, text: deployLog('ok') },
							{ project: false, text: deployLog(`token ${TOKEN}`) }
						],
						state: JSON.stringify({ buildEnv: { SENTRY_AUTH_TOKEN: TOKEN } }),
						bindings: ['ASSETS', 'SENTRY_AUTH_TOKEN']
					})
				)
			)
		).toEqual([
			'Token absent: Alchemy run logs',
			'Token absent: Alchemy state',
			'Worker binds no SENTRY_AUTH_TOKEN'
		]);
	});

	it('fails on empty or unreadable input', () => {
		expect(
			failing(checks.leftovers({ token: TOKEN, runLogs: null, state: '', bindings: [] }))
		).toHaveLength(3);
		expect(failing(checks.leftovers(leftovers({ token: '' })))).toEqual([
			'Token absent: Alchemy run logs',
			'Token absent: Alchemy state'
		]);
	});
});

describe('summary', () => {
	const OLD_LOG = 'Total Upload: 5346.65 KiB / gzip: 1846.02 KiB\nYour Worker has access to';
	const OLD_TREE = [
		{ name: '_worker.js', size: 5_474_971 },
		{ name: '_worker.js.map', size: 20_657_756 },
		{ name: 'README.md', size: 113 }
	];

	it('reads the old upload size without maps and the README', () => {
		expect(oldSize(OLD_LOG, OLD_TREE)).toEqual({
			totalUpload: 'Total Upload: 5346.65 KiB / gzip: 1846.02 KiB',
			bytes: 5_474_971
		});
		expect(oldSize('', OLD_TREE)).toBeNull();
		expect(oldSize(OLD_LOG, null)).toBeNull();
	});

	it('passes a line only when every condition of it ran and passed', () => {
		const ran = [
			...checks.stack(stack()),
			...checks.served(served()),
			...checks.leftovers(leftovers())
		];
		const old = oldSize(OLD_LOG, OLD_TREE);
		expect(summary(ran, old, 4_753_730).passed).toBe(true);
		const { text, passed } = summary(
			ran.filter((verdict) => verdict.name !== 'Token absent: Alchemy state'),
			old,
			4_753_730
		);
		expect(passed).toBe(false);
		expect(text).toContain('| token-absent | FAIL |');
		expect(text).toContain(
			'| size-limit | PASS |\n| size-stack | 4753730 bytes |\n| size-old | Total Upload: 5346.65 KiB'
		);
		expect(text).not.toContain(TOKEN);
		expect(text).not.toContain(KEY);
	});
});
