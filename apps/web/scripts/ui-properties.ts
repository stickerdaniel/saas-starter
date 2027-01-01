import { randomBytes } from 'node:crypto';
import {
	accessSync,
	constants,
	createReadStream,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { chromium } from '@playwright/test';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import * as Option from 'effect/Option';
import * as Command from 'effect/cli/Command';
import * as Flag from 'effect/cli/Flag';
import * as v from 'valibot';
import { isPortAvailable, resolveTestPort } from './dev-ports';
import { ATTACHMENT_FIXTURE, SEEDED_QUESTION, showsEveryFile } from '../e2e/properties/seed';
import {
	LOCAL_SEEDED_ADMIN,
	localConvexStartupBudget
} from '@repo/backend/scripts/local-convex-env.ts';
import { handler, runCli } from './process/cli';
import { runCommand, type CommandResult, type CommandSpec } from './process/command-runner';
import { testBackendUrlFile } from './test-backend-url';

const READY_PATH = '/en';
const DEFAULT_LIMIT_SECONDS = 180;
const BOMBADIL_SLACK_MS = 60_000;
const DEPLOY_TIMEOUT_MS = '300000';
const SCREENSHOT_STATES = 20;
const RELOAD_LINE = 'optimized dependencies changed. reloading';
const SPAN_SHARE = 0.8;
const MIN_ON_SURFACE_SHARE = 0.95;
const BREAKPOINTS = [1024, 1280];
const TIME_LIMIT_HEADING = /^Test finished after time limit(?:, finding (\d+) violations?)?!$/;

type PlantMode = 'stop' | 'collect';

export type Plant = { name: string; marker?: string; mode: PlantMode };

export const PLANTS: readonly Plant[] = [
	{ name: 'noUncaughtExceptions', marker: 'planted uncaught exception', mode: 'stop' },
	{ name: 'noUnhandledPromiseRejections', marker: 'planted unhandled rejection', mode: 'stop' },
	{ name: 'noReportedClientErrors', marker: 'planted reported client error', mode: 'stop' },
	{ name: 'threadKeepsItsDraft', mode: 'stop' },
	{ name: 'layoutKeepsTheDraft', mode: 'collect' },
	{ name: 'threadKeepsItsFiles', mode: 'stop' }
];

const TraceStateSchema = v.object({
	index: v.number(),
	metadata: v.object({
		timestamp: v.number(),
		action: v.nullable(v.union([v.string(), v.record(v.string(), v.unknown())])),
		state: v.object({ url: v.string() }),
		snapshots: v.array(v.object({ name: v.string(), value: v.unknown() })),
		violations: v.array(v.object({ name: v.string(), violation: v.unknown() }))
	})
});

export type TraceState = v.InferOutput<typeof TraceStateSchema>;

/** The last line of a trace that ended, by the time limit or an error, before the next state. */
const EndWithoutStateSchema = v.object({
	error: v.object({ kind: v.picklist(['time_limit', 'failed']) })
});

const CELLS = {
	reportedClientErrors: v.array(v.string()),
	place: v.object({ path: v.string(), open: v.boolean(), document: v.number() }),
	composers: v.array(
		v.object({ thread: v.nullable(v.string()), draft: v.string(), files: v.array(v.string()) })
	),
	storedFiles: v.record(v.string(), v.array(v.string())),
	sentFrom: v.nullable(v.string()),
	viewport: v.number()
};

export function parseTraceLine(line: string): TraceState | null {
	const record: unknown = JSON.parse(line);
	return v.is(EndWithoutStateSchema, record) ? null : v.parse(TraceStateSchema, record);
}

export type RecordedViolation = { state: number; second: number; property: string; text: string };

export type TraceSummary = {
	states: number;
	spanSeconds: number;
	onSurfaceShare: number;
	surfaceActions: number;
	launcherToggles: number;
	typedTexts: number;
	composerEdits: number;
	departures: number;
	comparisons: number;
	held: number;
	dropped: number;
	openAtEnd: number;
	threadSwitches: number;
	breakpointCrossings: number;
	layoutComparisons: number;
	layoutHeld: number;
	fileComparisons: number;
	fileHeld: number;
	missingCells: string[];
	violations: RecordedViolation[];
};

const MINIMUM_COUNTS = [
	'surfaceActions',
	'launcherToggles',
	'typedTexts',
	'composerEdits',
	'comparisons',
	'threadSwitches',
	'breakpointCrossings',
	'layoutComparisons',
	'fileComparisons'
] as const satisfies ReadonlyArray<keyof TraceSummary>;

type Count = (typeof MINIMUM_COUNTS)[number];

export type Surface = {
	path: string;
	start: string;
	specification: string;
	cells: ReadonlyArray<keyof typeof CELLS>;
	minimumsPer180Seconds: Partial<Record<Count, number>>;
	plants: readonly string[];
	signsIn: boolean;
	attachesFiles: boolean;
};

export const SURFACES = {
	'support-widget': {
		path: '/en',
		start: '/en?support=open',
		specification: 'e2e/properties/support-widget.ts',
		cells: ['reportedClientErrors', 'place', 'composers'],
		minimumsPer180Seconds: {
			surfaceActions: 600,
			launcherToggles: 25,
			typedTexts: 30,
			composerEdits: 10,
			comparisons: 10
		},
		plants: [
			'noUncaughtExceptions',
			'noUnhandledPromiseRejections',
			'noReportedClientErrors',
			'threadKeepsItsDraft'
		],
		signsIn: false,
		attachesFiles: false
	},
	'admin-support': {
		path: '/en/admin/support',
		start: '/en/admin/support',
		specification: 'e2e/properties/admin-support.ts',
		cells: ['reportedClientErrors', 'place', 'composers', 'storedFiles', 'sentFrom', 'viewport'],
		minimumsPer180Seconds: {
			surfaceActions: 482.1,
			threadSwitches: 1.8,
			breakpointCrossings: 4.5,
			comparisons: 2.1,
			layoutComparisons: 0.9,
			fileComparisons: 0.3
		},
		plants: ['threadKeepsItsDraft', 'layoutKeepsTheDraft', 'threadKeepsItsFiles'],
		signsIn: true,
		attachesFiles: true
	}
} satisfies Record<string, Surface>;

export type SurfaceName = keyof typeof SURFACES;

const actionKind = (action: TraceState['metadata']['action']) =>
	action === null || typeof action === 'string' ? action : Object.keys(action)[0];

function place(url: string, surfacePath: string) {
	const parsed = new URL(url);
	return {
		onSurface: parsed.pathname === surfacePath,
		open: parsed.searchParams.get('support') === 'open'
	};
}

type Home = { path: string; document: number };
type Memory = Home & { draft: string };

const sameHome = (left: Home, right: Home) =>
	left.path === right.path && left.document === right.document;

export function writeAttachmentFixture(file: string, text: string): void {
	try {
		writeFileSync(file, text, { flag: 'wx' });
	} catch (error) {
		if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
		if (!lstatSync(file).isFile() || readFileSync(file, 'utf8') !== text) {
			throw new HarnessFailure('setup', `${file} exists and is not the attachment fixture`);
		}
	}
}

const sideOf = (width: number) => BREAKPOINTS.filter((breakpoint) => width >= breakpoint).length;

function cell<T extends v.GenericSchema>(
	snapshots: TraceState['metadata']['snapshots'],
	name: string,
	schema: T
): v.InferOutput<T> | undefined {
	const parsed = v.safeParse(schema, snapshots.find((snapshot) => snapshot.name === name)?.value);
	return parsed.success ? parsed.output : undefined;
}

export function summarizeTrace(
	states: readonly TraceState[],
	surface: Pick<Surface, 'path' | 'cells'>
): TraceSummary {
	const first = states[0]?.metadata.timestamp ?? 0;
	const last = states.at(-1)?.metadata.timestamp ?? first;
	const missing = new Set<string>();
	const violations: RecordedViolation[] = [];
	let onSurfaceStates = 0;
	let surfaceActions = 0;
	let launcherToggles = 0;
	let typedTexts = 0;
	let composerEdits = 0;
	let departures = 0;
	let comparisons = 0;
	let held = 0;
	let dropped = 0;
	let threadSwitches = 0;
	let breakpointCrossings = 0;
	let layoutComparisons = 0;
	let layoutHeld = 0;
	let fileComparisons = 0;
	let fileHeld = 0;
	let previous: ReturnType<typeof place> | undefined;
	let previousDrafts: string[] | undefined;
	let previousWidth: number | undefined;
	let lastThread: string | undefined;
	let lastShown = new Map<string, Memory>();
	let layoutMemory: { thread: string; draft: string; width: number } | undefined;
	let filesShown: (Home & { thread: string }) | undefined;
	const filesPending = new Map<string, Home>();
	const pending = new Map<string, Memory>();

	for (const { index, metadata } of states) {
		const here = place(metadata.state.url, surface.path);
		const kind = actionKind(metadata.action);
		for (const name of surface.cells)
			if (cell(metadata.snapshots, name, CELLS[name]) === undefined) missing.add(name);
		const home = cell(metadata.snapshots, 'place', CELLS.place);
		const composers = cell(metadata.snapshots, 'composers', CELLS.composers);
		const stored = cell(metadata.snapshots, 'storedFiles', CELLS.storedFiles) ?? {};
		const sentFrom = cell(metadata.snapshots, 'sentFrom', CELLS.sentFrom) ?? null;
		const width = surface.cells.includes('viewport')
			? cell(metadata.snapshots, 'viewport', CELLS.viewport)
			: undefined;
		if (here.onSurface) onSurfaceStates += 1;
		if (previous) {
			if (previous.onSurface && kind !== null && kind !== 'Wait') surfaceActions += 1;
			if (previous.onSurface && kind === 'TypeText') typedTexts += 1;
			if (previous.open !== here.open) launcherToggles += 1;
		}
		if (
			width !== undefined &&
			previousWidth !== undefined &&
			sideOf(width) !== sideOf(previousWidth)
		)
			breakpointCrossings += 1;
		if (home && composers) {
			const drafts = composers.map((shown) => shown.draft);
			if (
				(kind === 'TypeText' || kind === 'PressKey') &&
				previousDrafts?.length &&
				drafts.length &&
				previousDrafts.join('\u0000') !== drafts.join('\u0000')
			)
				composerEdits += 1;
			previousDrafts = drafts;
			for (const [thread, memory] of pending) {
				if (sameHome(memory, home)) continue;
				pending.delete(thread);
				dropped += 1;
			}
			const threaded = composers.flatMap(({ thread, draft, files }) =>
				thread === null ? [] : [{ thread, draft, files }]
			);
			const shownDraft = (thread: string) =>
				threaded.find((shown) => shown.thread === thread)?.draft;
			for (const [thread, memory] of pending) {
				const draft = shownDraft(thread);
				if (draft === undefined) continue;
				pending.delete(thread);
				if (sentFrom === thread) continue;
				comparisons += 1;
				if (draft.includes(memory.draft)) held += 1;
			}
			for (const [thread, memory] of lastShown) {
				if (shownDraft(thread) !== undefined || memory.draft.trim() === '') continue;
				if (!sameHome(memory, home)) dropped += 1;
				else if (!pending.has(thread)) {
					pending.set(thread, memory);
					departures += 1;
				}
			}
			if (layoutMemory && width !== undefined && width !== layoutMemory.width) {
				const draft = shownDraft(layoutMemory.thread);
				if (draft !== undefined) {
					layoutComparisons += 1;
					if (draft.includes(layoutMemory.draft)) layoutHeld += 1;
				}
			}
			const [only, ...others] = threaded;
			const single = only && others.length === 0 ? only : undefined;
			const shownFiles = (thread: string) =>
				threaded.find((shown) => shown.thread === thread)?.files;
			const storedFiles = (thread: string) => stored[thread] ?? [];
			for (const [thread, memory] of filesPending) {
				if (!sameHome(memory, home)) {
					filesPending.delete(thread);
					continue;
				}
				const files = shownFiles(thread);
				if (files === undefined) continue;
				filesPending.delete(thread);
				if (storedFiles(thread).length === 0) continue;
				fileComparisons += 1;
				if (showsEveryFile(files, storedFiles(thread))) fileHeld += 1;
			}
			if (filesShown && shownFiles(filesShown.thread) === undefined && sameHome(filesShown, home))
				filesPending.set(filesShown.thread, filesShown);
			const singleStored = single ? storedFiles(single.thread) : [];
			filesShown =
				single && singleStored.length > 0 && showsEveryFile(single.files, singleStored)
					? { ...home, thread: single.thread }
					: undefined;
			lastShown = single ? new Map([[single.thread, { ...home, draft: single.draft }]]) : new Map();
			layoutMemory =
				single && width !== undefined && single.draft.trim() !== ''
					? { ...single, width }
					: undefined;
			if (single && lastThread !== undefined && single.thread !== lastThread) threadSwitches += 1;
			if (single) lastThread = single.thread;
		} else {
			layoutMemory = undefined;
			filesShown = undefined;
		}
		for (const { name, violation } of metadata.violations) {
			violations.push({
				state: index,
				second: Math.round((metadata.timestamp - first) / 1e5) / 10,
				property: name,
				text: JSON.stringify(violation)
			});
		}
		previous = here;
		previousWidth = width;
	}

	return {
		states: states.length,
		spanSeconds: Math.round((last - first) / 1e5) / 10,
		onSurfaceShare:
			states.length === 0 ? 0 : Math.round((onSurfaceStates / states.length) * 1000) / 1000,
		surfaceActions,
		launcherToggles,
		typedTexts,
		composerEdits,
		departures,
		comparisons,
		held,
		dropped,
		openAtEnd: pending.size,
		threadSwitches,
		breakpointCrossings,
		layoutComparisons,
		layoutHeld,
		fileComparisons,
		fileHeld,
		missingCells: [...missing].sort(),
		violations
	};
}

export type HarnessReason =
	| 'port-taken'
	| 'plant-tree'
	| 'plant-not-applied'
	| 'stack-start'
	| 'setup'
	| 'no-browser'
	| 'bombadil-error'
	| 'dead-end'
	| 'wrong-heading'
	| 'short-span'
	| 'under-explored'
	| 'missing-cell'
	| 'plant-missed'
	| 'plant-wrong-property'
	| 'interrupted'
	| 'unexpected';

export type Outcome =
	| { outcome: 'completed' | 'finding' | 'void' | 'plant-found' }
	| { outcome: 'harness-error'; reason: HarnessReason };

export const EXIT_CODES = {
	completed: 0,
	'plant-found': 0,
	'harness-error': 1,
	finding: 2,
	void: 3
} satisfies Record<Outcome['outcome'], number>;

export type RunFacts = {
	exitCode: number | null;
	heading: string | null;
	reloaded: boolean;
	limitSeconds: number;
	minimumsPer180Seconds: Surface['minimumsPer180Seconds'];
	summary: TraceSummary;
	plant?: Plant;
};

const harnessError = (reason: HarnessReason): Outcome => ({ outcome: 'harness-error', reason });

function underExplored({ summary, limitSeconds, minimumsPer180Seconds }: RunFacts): boolean {
	const scale = limitSeconds / 180;
	return (
		summary.onSurfaceShare < MIN_ON_SURFACE_SHARE ||
		MINIMUM_COUNTS.some((count) => summary[count] < (minimumsPer180Seconds[count] ?? 0) * scale)
	);
}

function classifyPlant(facts: RunFacts, plant: Plant): Outcome {
	if (facts.exitCode !== 2) return harnessError('plant-missed');
	const { violations, spanSeconds } = facts.summary;
	const carriesMarker = (violation: RecordedViolation) =>
		violation.property === plant.name &&
		(plant.marker === undefined || violation.text.includes(plant.marker));
	if (plant.mode === 'collect') {
		if (!TIME_LIMIT_HEADING.test(facts.heading ?? '')) return harnessError('wrong-heading');
		if (spanSeconds < facts.limitSeconds * SPAN_SHARE) return harnessError('short-span');
		return violations.some(carriesMarker)
			? { outcome: 'plant-found' }
			: harnessError('plant-missed');
	}
	const firstState = violations[0]?.state;
	const firstSet = violations.filter((violation) => violation.state === firstState);
	return firstSet.some(carriesMarker)
		? { outcome: 'plant-found' }
		: harnessError('plant-wrong-property');
}

export function classifyRun(facts: RunFacts): Outcome {
	if (facts.exitCode !== 0 && facts.exitCode !== 2) return harnessError('bombadil-error');
	if (facts.plant) return classifyPlant(facts, facts.plant);
	if (facts.exitCode === 2) return { outcome: 'finding' };
	if (facts.reloaded) return { outcome: 'void' };
	if (facts.heading !== 'Test finished after time limit!') return harnessError('wrong-heading');
	if (facts.summary.spanSeconds < facts.limitSeconds * SPAN_SHARE)
		return harnessError('short-span');
	if (facts.summary.missingCells.length > 0) return harnessError('missing-cell');
	if (underExplored(facts)) return harnessError('under-explored');
	return { outcome: 'completed' };
}

export function bombadilHeading(log: string): string | null {
	const lines = stripVTControlCharacters(log).split('\n');
	return (
		lines.map((line) => line.trim()).find((line) => /^Test (finished|stopped|was)/.test(line)) ??
		null
	);
}

class HarnessFailure extends Error {
	constructor(
		readonly reason: HarnessReason,
		detail: string
	) {
		super(detail);
	}
}

/** The names Bombadil looks up in the search path. */
const BROWSER_NAMES = [
	'google-chrome-stable',
	'google-chrome',
	'chromium-browser',
	'chromium',
	'chrome'
];

function isExecutable(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

/**
 * Bombadil reads `CHROME`, then the search path, then the system's install locations. It does
 * not know where Playwright installs its Chromium.
 */
export function browserEnv(
	env: Record<string, string | undefined>,
	playwrightChromium: string
): { CHROME?: string } {
	if (env.CHROME) return {};
	const suffix = process.platform === 'win32' ? '.exe' : '';
	const inSearchPath = (env.PATH ?? '')
		.split(path.delimiter)
		.some((directory) =>
			BROWSER_NAMES.some((name) => isExecutable(path.join(directory, `${name}${suffix}`)))
		);
	return !inSearchPath && isExecutable(playwrightChromium) ? { CHROME: playwrightChromium } : {};
}

export function missingBrowser(bombadilOutput: string): string | null {
	return bombadilOutput.includes('failed to locate chromium/chrome executable')
		? 'Bombadil found no Chromium. Run "bunx playwright install chromium" in apps/web.'
		: null;
}

export function deadEnd(
	bombadilOutput: string,
	states: readonly TraceState[],
	specification: string
): string | null {
	if (!/^Error: no actions available$/m.test(stripVTControlCharacters(bombadilOutput))) return null;
	const last = states.at(-1);
	const where = last ? `state ${last.index} on ${last.metadata.state.url}` : 'the first state';
	return [
		`The walk ended at ${where}, because ${specification} offered no action there.`,
		'The last lines of bombadil.log name the steps that led there.',
		'If a user is stuck there too, fix the page.',
		'Otherwise add an action that leads on, such as Escape for an open menu, to the specification.'
	].join(' ');
}

const outputOf = (result: CommandResult) => `${result.stdout}${result.stderr}`;

function writeStackLogs(runDir: string, { stdout, stderr }: CommandResult) {
	writeFileSync(path.join(runDir, 'stack.log'), stdout);
	writeFileSync(path.join(runDir, 'stack.err.log'), stderr);
}

async function mustRun(spec: CommandSpec, reason: HarnessReason): Promise<CommandResult> {
	const result = await runCommand(spec);
	if (!result.ok) throw new HarnessFailure(reason, result.diagnostic);
	return result;
}

async function statusOf(url: string, signal: AbortSignal): Promise<number | null> {
	try {
		return (await fetch(url, { signal })).status;
	} catch {
		return null;
	}
}

const answers = async (url: string, signal: AbortSignal) => (await statusOf(url, signal)) === 200;

const getUsability = makeFunctionReference<'query'>('capabilities:getUsability');
const getOrCreateWarmThread = makeFunctionReference<'mutation'>(
	'support/threads:getOrCreateWarmThread'
);
const sendMessage = makeFunctionReference<'mutation'>('support/messages:sendMessage');
const WarmThreadSchema = v.object({ threadId: v.string() });

function backendClient(cwd: string, signal: AbortSignal): ConvexHttpClient | undefined {
	const file = testBackendUrlFile(cwd);
	if (!existsSync(file)) return undefined;
	return new ConvexHttpClient(readFileSync(file, 'utf8').trim(), {
		fetch: Object.assign(
			(input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, { ...init, signal }),
			{ preconnect: fetch.preconnect }
		)
	});
}

async function backendAnswers(cwd: string, signal: AbortSignal): Promise<boolean> {
	const client = backendClient(cwd, signal);
	if (!client) return false;
	try {
		await client.query(getUsability, {});
		return true;
	} catch {
		return false;
	}
}

const BOMBADIL_COOKIE_ATTRIBUTES = new Set(['domain', 'path', 'secure', 'httponly']);

function cookieParts(setCookie: string) {
	const [pair = '', ...attributes] = setCookie.split(';').map((part) => part.trim());
	const separator = pair.indexOf('=');
	return { pair, value: separator < 0 ? '' : pair.slice(separator + 1), attributes };
}

export function bombadilCookie(setCookie: string): string | undefined {
	const { pair, value, attributes } = cookieParts(setCookie);
	if (value === '') return undefined;
	const kept = attributes.filter((attribute) => {
		const [name = ''] = attribute.split('=');
		return BOMBADIL_COOKIE_ATTRIBUTES.has(name.trim().toLowerCase());
	});
	return [pair, ...kept].join('; ');
}

export function redactCookies(log: string, cookies: readonly string[]): string {
	return cookies.reduce((text, cookie) => {
		const { value } = cookieParts(cookie);
		const unquoted = /^"(.*)"$/.exec(value)?.[1] ?? value;
		return [value, unquoted]
			.filter((shown) => shown !== '')
			.reduce((redacted, shown) => redacted.replaceAll(shown, '<redacted>'), text);
	}, log);
}

const TokenSchema = v.object({ token: v.string() });

async function visitorToken(origin: string, signal: AbortSignal) {
	const signIn = await fetch(`${origin}/api/auth/sign-in/anonymous`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin },
		body: '{}',
		signal
	});
	if (!signIn.ok) throw new Error(`visitor sign-in answered ${signIn.status}`);
	const cookie = signIn.headers
		.getSetCookie()
		.map((line) => cookieParts(line).pair)
		.join('; ');
	const response = await fetch(`${origin}/api/auth/convex/token`, { headers: { cookie }, signal });
	if (!response.ok) throw new Error(`visitor token answered ${response.status}`);
	return v.parse(TokenSchema, await response.json()).token;
}

async function signInAndSeed(origin: string, cwd: string, signal: AbortSignal) {
	const response = await fetch(`${origin}/api/auth/sign-in/email`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin },
		body: JSON.stringify({
			email: LOCAL_SEEDED_ADMIN.email,
			password: LOCAL_SEEDED_ADMIN.password
		}),
		redirect: 'manual',
		signal
	});
	const cookies = response.headers.getSetCookie().flatMap((line) => bombadilCookie(line) ?? []);
	if (!response.ok || cookies.length === 0) {
		throw new HarnessFailure(
			'setup',
			`sign-in answered ${response.status} with ${cookies.length} cookies`
		);
	}
	const client = backendClient(cwd, signal);
	if (!client) throw new HarnessFailure('setup', 'the test backend URL file is missing');
	try {
		for (const visitor of [1, 2]) {
			client.setAuth(await visitorToken(origin, signal));
			const { threadId } = v.parse(
				WarmThreadSchema,
				await client.mutation(getOrCreateWarmThread, { pageUrl: `${origin}/en` })
			);
			await client.mutation(sendMessage, {
				threadId,
				prompt: `Visitor ${visitor} ${SEEDED_QUESTION}.`,
				pageUrl: '/en'
			});
		}
	} catch (error) {
		throw new HarnessFailure('setup', error instanceof Error ? error.message : String(error));
	}
	return cookies;
}

/** The environment of the run's own stack, and how long the run waits for it. */
export function localStack(env: NodeJS.ProcessEnv, port: number) {
	const stackEnv = {
		RESET_LOCAL_BACKEND: 'true',
		LOCAL_CONVEX_DEPLOY_TIMEOUT_MS: env.LOCAL_CONVEX_DEPLOY_TIMEOUT_MS ?? DEPLOY_TIMEOUT_MS,
		TEST_VITE_PORT: String(port),
		CI: undefined,
		PORTLESS_SITE_URL: undefined
	};
	return { env: stackEnv, readyDeadlineMs: localConvexStartupBudget({ ...env, ...stackEnv }) };
}

type Readiness = {
	backendSeconds: number | null;
	firstPageRequestSeconds: number | null;
	pageSeconds: number | null;
	surfaceSeconds: number | null;
};

async function waitForSurface(
	url: string,
	cookies: readonly string[],
	signal: AbortSignal,
	deadlineMs: number,
	readiness: Readiness
) {
	const started = performance.now();
	const response = await fetch(url, {
		headers:
			cookies.length > 0
				? { cookie: cookies.map((cookie) => cookieParts(cookie).pair).join('; ') }
				: {},
		redirect: 'manual',
		signal: AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)])
	}).catch(() => null);
	if (signal.aborted) throw new HarnessFailure('interrupted', 'the run was interrupted');
	if (response?.status !== 200) {
		throw new HarnessFailure('setup', `${url} answered ${response?.status ?? 'nothing'}`);
	}
	readiness.surfaceSeconds = Number(((performance.now() - started) / 1000).toFixed(1));
}

async function waitUntilReady(
	origin: string,
	cwd: string,
	stack: Promise<CommandResult>,
	signal: AbortSignal,
	deadlineMs: number,
	readiness: Readiness
) {
	const started = performance.now();
	const elapsed = () => Number(((performance.now() - started) / 1000).toFixed(1));
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
	let stackEnded = false;
	const ended = () => {
		stackEnded = true;
	};
	void stack.then(ended, ended);
	while (!deadline.aborted && !stackEnded) {
		if (readiness.backendSeconds === null && (await backendAnswers(cwd, deadline))) {
			readiness.backendSeconds = elapsed();
		}
		if (readiness.backendSeconds !== null) {
			readiness.firstPageRequestSeconds ??= elapsed();
			if (await answers(`${origin}${READY_PATH}`, deadline)) {
				readiness.pageSeconds = elapsed();
				return;
			}
		}
		await sleep(1000, undefined, { signal: deadline }).catch(() => {});
	}
	throw new HarnessFailure(
		signal.aborted ? 'interrupted' : 'stack-start',
		stackEnded
			? 'the stack ended before it was ready, see stack.log'
			: `the stack was not ready after ${deadlineMs / 1000} s; LOCAL_CONVEX_DEPLOY_TIMEOUT_MS=<ms> lengthens the wait`
	);
}

function requireCheckoutTop(checkout: string) {
	if (existsSync(path.join(checkout, '.git'))) return;
	throw new HarnessFailure(
		'plant-tree',
		`${checkout} is not the top of a Git checkout; pass it with --checkout <dir>`
	);
}

export async function preparePlantTree(
	app: string,
	checkout: string,
	plant: string,
	signal: AbortSignal,
	tree: string
): Promise<string> {
	requireCheckoutTop(checkout);
	const member = path.relative(realpathSync(checkout), realpathSync(app));
	if (member === '..' || member.startsWith(`..${path.sep}`) || path.isAbsolute(member)) {
		throw new HarnessFailure('plant-tree', `${app} is not inside the checkout ${checkout}`);
	}
	const parts = member.split(path.sep).filter((part) => part !== '');
	const nested = parts
		.map((_, index) => path.join(checkout, ...parts.slice(0, index + 1)))
		.find((directory) => existsSync(path.join(directory, '.git')));
	if (nested !== undefined) {
		throw new HarnessFailure('plant-tree', `${nested} is a Git checkout inside ${checkout}`);
	}
	const status = await mustRun(
		{ command: 'git', args: ['status', '--porcelain'], cwd: checkout, signal },
		'plant-tree'
	);
	if (status.stdout.trim() !== '') {
		console.log(
			'Uncommitted changes of this checkout are not part of the plant run; it uses HEAD.'
		);
	}
	const archive = path.join(tree, 'head.tar');
	await mustRun(
		{ command: 'git', args: ['archive', '--output', archive, 'HEAD'], cwd: checkout, signal },
		'plant-tree'
	);
	await mustRun({ command: 'tar', args: ['-xf', archive, '-C', tree], signal }, 'plant-tree');
	rmSync(archive);
	await mustRun(
		{ command: 'bun', args: ['install', '--frozen-lockfile'], cwd: tree, signal },
		'plant-tree'
	);
	const appTree = path.resolve(tree, member);
	const patch = path.join(app, 'e2e', 'properties', 'plants', `${plant}.patch`);
	if (!existsSync(patch)) throw new HarnessFailure('plant-not-applied', `${patch} does not exist`);
	await mustRun(
		{ command: 'git', args: ['apply', '--check', patch], cwd: appTree, signal },
		'plant-not-applied'
	);
	await mustRun(
		{ command: 'git', args: ['apply', patch], cwd: appTree, signal },
		'plant-not-applied'
	);
	return appTree;
}

async function readStates(file: string): Promise<TraceState[]> {
	if (!existsSync(file)) return [];
	const states: TraceState[] = [];
	for await (const line of createInterface({ input: createReadStream(file) })) {
		const state = line.trim() === '' ? null : parseTraceLine(line);
		if (state) states.push(state);
	}
	return states;
}

function plantNamed(name: string, surface: Surface): Plant {
	const plant = PLANTS.find(
		(candidate) => candidate.name === name && surface.plants.includes(candidate.name)
	);
	if (!plant) throw new Error(`--plant must be one of: ${surface.plants.join(', ')}`);
	return plant;
}

interface PropertyRun {
	readonly limitSeconds: number;
	readonly surfaceName: SurfaceName;
	readonly plantName: string | undefined;
	readonly checkout: string | undefined;
}

async function explore(options: PropertyRun): Promise<number> {
	const { limitSeconds, surfaceName } = options;
	const surface: Surface = SURFACES[surfaceName];
	const plant =
		options.plantName === undefined ? undefined : plantNamed(options.plantName, surface);
	const root = path.resolve(import.meta.dirname, '..');
	const stamp = new Date().toISOString().replaceAll(':', '-');
	const runDir = path.join(
		root,
		'test-results',
		'properties',
		`${stamp}-${randomBytes(3).toString('hex')}`
	);
	mkdirSync(runDir, { recursive: true });
	console.log(`Run directory: ${runDir}`);

	const interrupt = new AbortController();
	const onSignal = () => interrupt.abort();
	process.once('SIGINT', onSignal);
	process.once('SIGTERM', onSignal);

	const stackControl = new AbortController();
	let tree: string | undefined;
	let stack: Promise<CommandResult> | undefined;
	let facts: Omit<RunFacts, 'summary'> = {
		exitCode: null,
		heading: null,
		reloaded: false,
		limitSeconds,
		minimumsPer180Seconds: surface.minimumsPer180Seconds,
		plant
	};
	let summary = summarizeTrace([], surface);
	let reload: string | null = null;
	const readiness: Readiness = {
		backendSeconds: null,
		firstPageRequestSeconds: null,
		pageSeconds: null,
		surfaceSeconds: null
	};
	let outcome: Outcome;

	try {
		const checkout = options.checkout === undefined ? root : path.resolve(options.checkout);
		if (plant) requireCheckoutTop(checkout);
		const port = resolveTestPort();
		const origin = `http://localhost:${port}`;
		const loopbacksFree = await Promise.all(
			['127.0.0.1', '::1'].map((host) => isPortAvailable(port, host))
		);
		if (
			loopbacksFree.includes(false) ||
			(await statusOf(origin, AbortSignal.timeout(2000))) !== null
		) {
			throw new HarnessFailure('port-taken', `port ${port} is taken; the run must own its stack`);
		}
		let cwd = root;
		if (plant) {
			tree = mkdtempSync(path.join(tmpdir(), 'ui-properties-'));
			cwd = await preparePlantTree(root, checkout, plant.name, interrupt.signal, tree);
		}

		const { env, readyDeadlineMs } = localStack(process.env, port);
		stack = runCommand({
			command: 'bun',
			args: ['run', 'dev:test'],
			cwd,
			env,
			signal: AbortSignal.any([interrupt.signal, stackControl.signal])
		});
		await waitUntilReady(origin, cwd, stack, interrupt.signal, readyDeadlineMs, readiness);
		const cookies = surface.signsIn ? await signInAndSeed(origin, cwd, interrupt.signal) : [];
		await waitForSurface(
			`${origin}${surface.start}`,
			cookies,
			interrupt.signal,
			readyDeadlineMs,
			readiness
		);

		const trace = path.join(runDir, 'run.trace');
		if (surface.attachesFiles)
			writeAttachmentFixture(ATTACHMENT_FIXTURE.path, ATTACHMENT_FIXTURE.text);
		const bombadil = await runCommand({
			command: 'bun',
			args: [
				'run',
				'bombadil',
				'browser',
				'test',
				'--headless',
				...(plant?.mode === 'collect' ? [] : ['--exit-on-violation']),
				'--instrument-javascript',
				'',
				'--time-limit',
				`${limitSeconds}s`,
				'--allow-url',
				`${origin}${surface.path}`,
				'--allow-url',
				`${origin}${surface.path}?*`,
				...cookies.flatMap((cookie) => ['--cookie', cookie]),
				'--output-path',
				trace,
				`${origin}${surface.start}`,
				surface.specification
			],
			cwd,
			env: browserEnv(process.env, chromium.executablePath()),
			timeoutMs: limitSeconds * 1000 + BOMBADIL_SLACK_MS,
			signal: interrupt.signal
		});
		writeFileSync(path.join(runDir, 'bombadil.log'), redactCookies(outputOf(bombadil), cookies));
		stackControl.abort();
		const stackResult = await stack;
		writeStackLogs(runDir, stackResult);
		const stackLog = outputOf(stackResult);
		if (interrupt.signal.aborted)
			throw new HarnessFailure('interrupted', 'the run was interrupted');

		const noBrowser = missingBrowser(outputOf(bombadil));
		if (noBrowser) throw new HarnessFailure('no-browser', noBrowser);

		const statesFile = path.join(runDir, 'states.jsonl');
		if (existsSync(trace)) {
			const decoder = Bun.spawn(['bun', 'run', 'bombadil', 'trace', trace, '--json'], {
				cwd,
				stdout: Bun.file(statesFile),
				stderr: 'pipe'
			});
			const stopDecoder = () => decoder.kill();
			interrupt.signal.addEventListener('abort', stopDecoder, { once: true });
			const decoded = await decoder.exited;
			interrupt.signal.removeEventListener('abort', stopDecoder);
			if (interrupt.signal.aborted)
				throw new HarnessFailure('interrupted', 'the run was interrupted');
			if (decoded !== 0) {
				throw new HarnessFailure('bombadil-error', await new Response(decoder.stderr).text());
			}
		}
		const states = await readStates(statesFile);
		summary = summarizeTrace(states, surface);
		reload =
			stripVTControlCharacters(stackLog)
				.split('\n')
				.find((line) => line.includes(RELOAD_LINE))
				?.trim() ?? null;
		facts = {
			...facts,
			exitCode: bombadil.ok ? 0 : (bombadil.exitCode ?? null),
			heading: bombadilHeading(bombadil.stdout),
			reloaded: reload !== null
		};
		const noWayOn = deadEnd(outputOf(bombadil), states, surface.specification);
		if (noWayOn) throw new HarnessFailure('dead-end', noWayOn);
		outcome = classifyRun({ ...facts, summary });
		if (summary.violations.length > 0) {
			const last = summary.states;
			const screenshots = await runCommand({
				command: 'bun',
				args: [
					'run',
					'bombadil',
					'trace',
					trace,
					'--state',
					`${Math.max(0, last - SCREENSHOT_STATES)}..${last}`,
					'--screenshots',
					path.join(runDir, 'screenshots')
				],
				cwd,
				signal: interrupt.signal
			});
			if (!screenshots.ok) {
				writeFileSync(path.join(runDir, 'screenshots.err.log'), `${screenshots.diagnostic}\n`);
			}
		}
		if (interrupt.signal.aborted)
			throw new HarnessFailure('interrupted', 'the run was interrupted');
	} catch (error) {
		const failure =
			error instanceof HarnessFailure
				? error
				: new HarnessFailure(
						'unexpected',
						error instanceof Error ? (error.stack ?? error.message) : String(error)
					);
		outcome = harnessError(failure.reason);
		if (failure.reason === 'no-browser' || failure.reason === 'dead-end')
			console.error(failure.message);
		writeFileSync(path.join(runDir, 'error.log'), `${failure.reason}: ${failure.message}\n`);
	} finally {
		stackControl.abort();
		if (stack) {
			if (!existsSync(path.join(runDir, 'stack.log'))) writeStackLogs(runDir, await stack);
		}
		if (tree) rmSync(tree, { recursive: true, force: true });
		process.off('SIGINT', onSignal);
		process.off('SIGTERM', onSignal);
	}

	const exitCode = EXIT_CODES[outcome.outcome];
	const { violations, ...counts } = summary;
	const tailGapSeconds = Number((limitSeconds - counts.spanSeconds).toFixed(1));
	writeFileSync(
		path.join(runDir, 'summary.json'),
		`${JSON.stringify({ ...outcome, exitCode, bombadilExitCode: facts.exitCode, heading: facts.heading, reloaded: facts.reloaded, reload, limitSeconds, surface: surfaceName, plant: plant?.name, readiness, ...counts, tailGapSeconds, violations: violations.map(({ state, second, property }) => ({ state, second, property })) }, null, '\t')}\n`
	);
	console.log(`Outcome: ${outcome.outcome}${'reason' in outcome ? ` (${outcome.reason})` : ''}`);
	console.log(JSON.stringify(counts));
	for (const violation of violations)
		console.log(
			`Violation: ${violation.property} at state ${violation.state}, ${violation.second} s`
		);
	console.log(`Run directory: ${runDir}`);
	return exitCode;
}

const command = Command.make(
	'test:properties',
	{
		limitSeconds: Flag.Int('time-limit').pipe(
			Flag.withMetavar('seconds'),
			Flag.filter(
				(seconds) => seconds >= 1,
				() => 'a positive number of seconds'
			),
			Flag.withDefault(DEFAULT_LIMIT_SECONDS),
			Flag.withDescription(`Length of the run. Default: ${DEFAULT_LIMIT_SECONDS}`)
		),
		surfaceName: Flag.Literals('surface', Object.keys(SURFACES) as SurfaceName[]).pipe(
			Flag.withDefault('support-widget'),
			Flag.withDescription('Part of the app to explore. Default: support-widget')
		),
		plantName: Flag.String('plant').pipe(
			Flag.optional,
			Flag.withDescription('Apply this known defect first and expect the run to find it')
		),
		checkout: Flag.String('checkout').pipe(
			Flag.withMetavar('directory'),
			Flag.withDescription('Repository root whose HEAD a plant run copies. The last one counts'),
			Flag.atLeast(0),
			Flag.map((directories) => directories.at(-1))
		)
	},
	handler(async ({ plantName, ...input }) => {
		process.exit(await explore({ ...input, plantName: Option.getOrUndefined(plantName) }));
	})
).pipe(Command.withDescription('Explore a surface of the local test stack for broken properties.'));

if (import.meta.main && !(await runCli(command))) process.exitCode = 1;
