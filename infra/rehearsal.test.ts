import { describe, expect, it } from 'bun:test';
import {
	acceptance,
	CONFLICT_SITE_URL,
	findings,
	hmac,
	httpCheck,
	readStackLog,
	ROW_THREAD,
	snapshot,
	summary,
	type Evidence,
	type HttpDeps,
	type Observed
} from './rehearsal.ts';

const DASH = String.fromCodePoint(0x2014);
const ORIGIN = 'https://saas-starter.zone.workers.dev';
const CONVEX_URL = 'https://pair-1.convex.cloud';
const SHA = 'c'.repeat(40);
const digest = hmac(new Uint8Array(32).fill(7));

const PRETTY_LINES = `
import { prettyLine } from './node_modules/alchemy/src/Util/ConsoleSink.ts';
for (const [resource, text, colors] of JSON.parse(await Bun.stdin.text()))
	console.log(prettyLine({ date: new Date(0), level: 'Info', text, resource, colors }));
`;

const LINES: Array<[string, string, boolean]> = [
	['AfterPush', 'create', false],
	['Backend', 'adopted', false],
	['Functions', 'adopted', true],
	['Prepare', 'create', false],
	['RunKey', 'replace', false],
	['Web', 'adopted (local \u2192 live)', false],
	['Web/OLD_BINDING', 'unbind', false],
	['RunKey', 'deleting', false],
	['RunKey', 'replaced \u2014 rotated (2s)', false],
	['Web', 'deleted 3 stale chunks from .svelte-kit', false],
	['Web', 'adopted \u2014 Deleting removed secret OLD_SECRET ... (41s)', false],
	['Web', 'replace', false],
	['Functions', 'orphaning', true],
	['Web', 'creating replacement', false]
];

const rendered = Bun.spawnSync([process.execPath, '-e', PRETTY_LINES], {
	cwd: import.meta.dirname,
	stdin: Buffer.from(JSON.stringify(LINES))
})
	.stdout.toString()
	.split('\n');

const line = (resource: string, text: string, colors = false) => {
	const index = LINES.findIndex(([r, t, c]) => r === resource && t === text && c === colors);
	const drawn = rendered[index];
	if (index < 0 || drawn === undefined)
		throw new Error(`No Alchemy line for [${resource}] ${text}.`);
	return drawn;
};

const ADOPTION_LOG = [
	'Plan: 3 to adopted, 1 to replace, 2 tasks',
	line('AfterPush', 'create'),
	line('Backend', 'adopted'),
	line('Functions', 'adopted', true),
	line('Prepare', 'create'),
	line('RunKey', 'replace'),
	line('Web', 'adopted (local → live)'),
	line('Web/OLD_BINDING', 'unbind'),
	'',
	line('RunKey', 'deleting'),
	line('RunKey', `replaced ${DASH} rotated (2s)`),
	line('Web', 'deleted 3 stale chunks from .svelte-kit'),
	line('Web', `adopted ${DASH} Deleting removed secret OLD_SECRET ... (41s)`),
	'Done: 6 succeeded (1m 2s)'
].join('\n');

interface Pair {
	A: MutableObserved;
	B: MutableObserved;
	C: MutableObserved;
}

type MutableObserved = { -readonly [Key in keyof Observed]: Observed[Key] } & {
	convexEnv: Record<string, string>;
	settings: { result: { bindings: Array<{ type: string; name: string; text?: string }> } };
};

const ROW = JSON.stringify({
	_id: 'k57a8f0row',
	_creationTime: 1,
	feature: 'ai_chat',
	threadId: ROW_THREAD,
	models: []
});

function observed(siteUrl: string, bindings: MutableObserved['settings']['result']['bindings']) {
	return {
		deployment: { name: 'pair-1', deploymentType: 'prod', deploymentUrl: CONVEX_URL },
		documents: `${ROW}\n`,
		convexEnv: {
			BETTER_AUTH_SECRET: 'better-auth-secret-value',
			SITE_URL: siteUrl,
			CAPABILITY_PROFILE: 'production',
			REHEARSAL_HAND_SET: 'hand-set-value'
		},
		settings: { result: { bindings } }
	} satisfies MutableObserved;
}

const OLD_PATH_BINDINGS = () => [
	{ type: 'assets', name: 'ASSETS' },
	{ type: 'version_metadata', name: 'CF_VERSION_METADATA' },
	{ type: 'secret_text', name: 'CONVEX_DEPLOY_KEY' },
	{ type: 'secret_text', name: 'CONVEX_MANAGEMENT_TOKEN' },
	{ type: 'secret_text', name: 'CONVEX_PREVIEW_DEPLOY_KEY' },
	{ type: 'secret_text', name: 'PUBLIC_CONVEX_URL' },
	{ type: 'secret_text', name: 'PUBLIC_CONVEX_SITE_URL' },
	{ type: 'secret_text', name: '__VARLOCK_ENV' },
	{ type: 'secret_text', name: 'REHEARSAL_SECRET' }
];

function pair(): Pair {
	const adopted = [
		...OLD_PATH_BINDINGS().filter((b) => !b.name.startsWith('PUBLIC_CONVEX')),
		{ type: 'plain_text', name: 'PUBLIC_CONVEX_URL', text: CONVEX_URL },
		{ type: 'plain_text', name: 'PUBLIC_CONVEX_SITE_URL', text: 'https://pair-1.convex.site' },
		{ type: 'plain_text', name: 'PUBLIC_SITE_URL', text: ORIGIN }
	];
	return {
		A: observed(CONFLICT_SITE_URL, OLD_PATH_BINDINGS()),
		B: observed(ORIGIN, adopted),
		C: observed(
			ORIGIN,
			OLD_PATH_BINDINGS().filter((b) => !b.name.startsWith('PUBLIC_CONVEX'))
		)
	};
}

function evidence(
	observedPair: Pair = pair(),
	options: { log?: string; probe?: boolean; http?: boolean } = {}
): Evidence {
	return {
		snapshots: {
			A: snapshot(observedPair.A, digest),
			B: snapshot(observedPair.B, digest),
			C: snapshot(observedPair.C, digest)
		},
		stackLog: readStackLog(options.log ?? ADOPTION_LOG),
		expected: { origin: digest(ORIGIN), conflict: digest(CONFLICT_SITE_URL) },
		probePassed: options.probe ?? true,
		httpPassed: options.http ?? true
	};
}

const failing = (subject: Evidence) =>
	acceptance(subject)
		.filter((line) => !line.passed)
		.map((line) => line.name);

describe('adoption rehearsal acceptance', () => {
	it('passes an adoption that kept the hand-made items and the deployment', () => {
		expect(failing(evidence())).toEqual([]);
	});

	const faults: Array<
		[string, (pair: Pair) => void, { log?: string; probe?: boolean; http?: boolean }]
	> = [
		['Same Convex deployment in A, B and C', (p) => (p.B.deployment = { name: 'pair-2' }), {}],
		[
			'Stack log: no replace or delete of Web, Backend and Functions',
			() => {},
			{ log: `${ADOPTION_LOG}\n${line('Web', 'replace')}` }
		],
		[
			'Stack log: no replace or delete of Web, Backend and Functions',
			() => {},
			{ log: `${ADOPTION_LOG}\n${line('Functions', 'orphaning', true)}` }
		],
		[
			'Stack log: no replace or delete of Web, Backend and Functions',
			() => {},
			{ log: ADOPTION_LOG.replace(line('Backend', 'adopted'), '') }
		],
		['aiUsage row in B and C with the _id of A', (p) => (p.C.documents = ''), {}],
		[
			'aiUsage row in B and C with the _id of A',
			(p) => (p.B.documents = ROW.replace('k57a8f0row', 'k57a8f0new')),
			{}
		],
		[
			'REHEARSAL_HAND_SET in B and C, same as A',
			(p) => (p.B.convexEnv.REHEARSAL_HAND_SET = 'overwritten'),
			{}
		],
		[
			'REHEARSAL_SECRET bound in B and C',
			(p) =>
				(p.C.settings.result.bindings = p.C.settings.result.bindings.filter(
					(b) => b.name !== 'REHEARSAL_SECRET'
				)),
			{}
		],
		[
			'Convex SITE_URL: conflict value in A, pair origin in B',
			(p) => (p.B.convexEnv.SITE_URL = CONFLICT_SITE_URL),
			{}
		],
		[
			'CAPABILITY_PROFILE same in A, B and C',
			(p) => (p.C.convexEnv.CAPABILITY_PROFILE = 'preview'),
			{}
		],
		['B: probe passed', () => {}, { probe: false }],
		['C: HTTP check passed', () => {}, { http: false }]
	];

	it.each(faults)('fails only "%s" for its fault', (name, plant, options) => {
		const observedPair = pair();
		plant(observedPair);
		expect(failing(evidence(observedPair, options))).toEqual([name]);
	});

	it('names the destructive actions of the kept resources', () => {
		const detail = acceptance(
			evidence(pair(), { log: `${ADOPTION_LOG}\n${line('Web', 'creating replacement')}` })
		).find((line) => !line.passed)?.detail;
		expect(detail).toBe('Web creating replacement');
	});
});

describe('adoption rehearsal findings', () => {
	it('records the credential bindings, binding moves and stack log removals', () => {
		expect(findings(evidence())).toEqual([
			'B: CONVEX_DEPLOY_KEY present, secret_text',
			'B: CONVEX_MANAGEMENT_TOKEN present, secret_text',
			'B: CONVEX_PREVIEW_DEPLOY_KEY present, secret_text',
			'B: __VARLOCK_ENV present, secret_text',
			'B: PUBLIC_CONVEX_URL present, plain_text',
			'B: PUBLIC_CONVEX_SITE_URL present, plain_text',
			'C: CONVEX_DEPLOY_KEY present, secret_text',
			'C: CONVEX_MANAGEMENT_TOKEN present, secret_text',
			'C: CONVEX_PREVIEW_DEPLOY_KEY present, secret_text',
			'C: __VARLOCK_ENV present, secret_text',
			'C: PUBLIC_CONVEX_URL absent',
			'C: PUBLIC_CONVEX_SITE_URL absent',
			'A to B: PUBLIC_SITE_URL appears, plain_text',
			'B to C: PUBLIC_CONVEX_SITE_URL disappears',
			'B to C: PUBLIC_CONVEX_URL disappears',
			'B to C: PUBLIC_SITE_URL disappears',
			'Stack log: unbind Web/OLD_BINDING',
			'Stack log: deleted removed secret OLD_SECRET'
		]);
	});

	it('prints verdicts and binding types without any value or digest', () => {
		const subject = evidence();
		const { text, passed } = summary(subject);
		expect(passed).toBe(true);
		expect(text).toContain('| REHEARSAL_HAND_SET | present | same as A | same as A |');
		expect(text).toContain('| SITE_URL | present | changed | changed |');
		expect(text).toContain(
			'| PUBLIC_CONVEX_URL | present, secret_text | changed, plain_text | absent |'
		);
		expect(text).toContain('| CONVEX_DEPLOY_KEY | present, secret_text | present, secret_text |');
		const pairValues = Object.values(pair()).flatMap((o: Observed) => [
			...Object.values(o.convexEnv),
			CONVEX_URL,
			ORIGIN,
			'k57a8f0row',
			'pair-1'
		]);
		const digests = Object.values(subject.snapshots).flatMap((s) => [
			...Object.values(s.convexEnv),
			...Object.values(s.bindings).flatMap((b) => (b.digest ? [b.digest] : []))
		]);
		for (const secret of [...pairValues, ...digests]) expect(text).not.toContain(secret);
	});
});

describe('pair HTTP check', () => {
	function deps(versions: () => string): HttpDeps & { elapsed: () => number } {
		let now = 0;
		return {
			fetch: async (url) =>
				new URL(url).pathname === '/_app/version.json'
					? Response.json({ version: versions() })
					: new Response('ok'),
			now: () => now,
			sleep: async (ms) => {
				now += ms;
			},
			wait: { deadlineMs: 180_000, intervalMs: 3_000, stableMs: 60_000 },
			elapsed: () => now
		};
	}

	it('passes once the commit is served for a stable streak', async () => {
		const served = ['d'.repeat(40), 'd'.repeat(40)];
		const check = deps(() => served.shift() ?? SHA);
		expect(await httpCheck(ORIGIN, SHA, check)).toBeUndefined();
		expect(check.elapsed()).toBeGreaterThanOrEqual(6_000 + 60_000);
	});

	it('fails a pair that keeps alternating between versions', async () => {
		let reads = 0;
		const check = deps(() => (reads++ % 2 === 0 ? SHA : 'd'.repeat(40)));
		expect(await httpCheck(ORIGIN, SHA, check)).toMatch(/version\.json|less than 60s/);
		expect(check.elapsed()).toBeGreaterThanOrEqual(177_000);
	});
});
