import { execFile } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	readdirSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_FIXTURE, showsEveryFile } from '../e2e/properties/seed';
import {
	bombadilHeading,
	browserEnv,
	classifyRun,
	deadEnd,
	localStack,
	missingBrowser,
	parseTraceLine,
	PLANTS,
	preparePlantTree,
	bombadilCookie,
	redactCookies,
	summarizeTrace,
	SURFACES,
	type Plant,
	type RunFacts,
	type TraceState,
	type TraceSummary,
	writeAttachmentFixture
} from './ui-properties';

const ORIGIN = 'http://localhost:21161';

const RECORDED_LINE = JSON.stringify({
	index: 5,
	metadata: {
		timestamp: 1796302893823200,
		action: {
			Click: {
				fingerprint: { tag: 'button', input_type: 'button', text_content: 'Toggle theme' },
				point: { x: 749.328125, y: 51.0 }
			}
		},
		state: { url: `${ORIGIN}/en?support=open`, screenshot: 'jpeg', branches: [] },
		snapshots: [
			{ index: 1, name: 'reportedClientErrors', value: [], time: 1796302893823200 },
			{
				index: 2,
				name: 'place',
				value: { path: '/en', open: true, document: 1796310984144.1 },
				time: 1796302893823200
			},
			{
				index: 3,
				name: 'composers',
				value: [
					{ thread: 'm97bjccey9tvm1rqj8v85jgk998kd7x8', draft: 'zq/o#Ò+\u2009)w9', files: [] }
				],
				time: 1796302893823200
			}
		],
		violations: []
	},
	payload_bytes: 37378
});

const DEAD_END_LINE = JSON.stringify({
	action: null,
	action_template_key: null,
	error: { kind: 'failed', message: 'no actions available' }
});

const WIDGET = SURFACES['support-widget'];
const ADMIN = SURFACES['admin-support'];

const summarize = (states: TraceState[]) => summarizeTrace(states, WIDGET);

const DOCUMENT = 1796310984144.1;
const FILE_NAME = ATTACHMENT_FIXTURE.name;
const THREAD = 'm97bjccey9tvm1rqj8v85jgk998kd7x8';
const OTHER_THREAD = 'm975vpyrdknkdgk2hbwfzv0ays7kd8sh';

type Composer = { thread: string | null; draft: string; files?: string[] };

function state(
	index: number,
	second: number,
	url: string,
	action: TraceState['metadata']['action'],
	violations: TraceState['metadata']['violations'] = [],
	composers: Composer[] = [],
	document = DOCUMENT
): TraceState {
	const { pathname, searchParams } = new URL(`${ORIGIN}${url}`);
	return {
		index,
		metadata: {
			timestamp: 1_796_302_893_000_000 + second * 1e6,
			action,
			state: { url: `${ORIGIN}${url}` },
			snapshots: [
				{ name: 'reportedClientErrors', value: [] },
				{
					name: 'place',
					value: { path: pathname, open: searchParams.get('support') === 'open', document }
				},
				{ name: 'composers', value: composers.map((shown) => ({ files: [], ...shown })) }
			],
			violations
		}
	};
}

const showing = (index: number, composers: Composer[], document = DOCUMENT) =>
	state(index, index, '/en?support=open', { Click: {} }, [], composers, document);

const clean: TraceSummary = {
	states: 1245,
	spanSeconds: 163.8,
	onSurfaceShare: 0.998,
	surfaceActions: 1200,
	launcherToggles: 76,
	typedTexts: 72,
	composerEdits: 60,
	departures: 30,
	comparisons: 26,
	held: 26,
	dropped: 2,
	openAtEnd: 1,
	threadSwitches: 0,
	breakpointCrossings: 0,
	layoutComparisons: 0,
	layoutHeld: 0,
	fileComparisons: 0,
	fileHeld: 0,
	missingCells: [],
	violations: []
};

const facts = (overrides: Partial<RunFacts>): RunFacts => ({
	exitCode: 0,
	heading: 'Test finished after time limit!',
	reloaded: false,
	limitSeconds: 180,
	minimumsPer180Seconds: WIDGET.minimumsPer180Seconds,
	summary: clean,
	...overrides
});

const plant = (name: string): Plant => {
	const found = PLANTS.find((candidate) => candidate.name === name);
	if (!found) throw new Error(`no plant ${name}`);
	return found;
};

const violation = (state: number, property: string, text = '"none"') => ({
	state,
	second: state / 10,
	property,
	text
});

describe('summarizeTrace', () => {
	it('reads a recorded trace line', () => {
		const summary = summarize([parseTraceLine(RECORDED_LINE)!]);
		expect(summary).toMatchObject({ states: 1, onSurfaceShare: 1, missingCells: [] });
	});

	it('reads no state from the action that the time limit cut off', () => {
		const cutOff = {
			action: { SetFileInputFiles: { selector: 'input[type="file"]', files: ['/tmp/file.txt'] } },
			action_template_key: 'f5a386f64f66a39f',
			error: { kind: 'time_limit' }
		};
		expect(parseTraceLine(JSON.stringify(cutOff))).toBeNull();
		expect(() => parseTraceLine(JSON.stringify({ ...cutOff, error: { kind: 'other' } }))).toThrow();
	});

	it('keeps the counts of a walk that ended in an error', () => {
		const summary = summarize(
			[RECORDED_LINE, DEAD_END_LINE].flatMap((line) => parseTraceLine(line) ?? [])
		);
		expect(summary).toMatchObject({ states: 1, onSurfaceShare: 1 });
	});

	it('counts actions on the surface, launcher toggles and typed texts', () => {
		const summary = summarize([
			state(0, 0, '/en?support=open', null),
			state(1, 1, '/en', { Click: {} }),
			state(2, 2, '/en?support=open', { Click: {} }),
			state(3, 3, '/en?support=open', { TypeText: {} }),
			state(4, 4, '/en?support=open', 'Wait'),
			state(5, 5, '/en/pricing', { Click: {} }),
			state(6, 6, '/en/pricing', { TypeText: {} })
		]);
		expect(summary).toMatchObject({
			states: 7,
			spanSeconds: 6,
			onSurfaceShare: 0.714,
			surfaceActions: 4,
			launcherToggles: 3,
			typedTexts: 1
		});
	});

	it('names a cell that a state does not carry', () => {
		const bare = state(0, 0, '/en', null);
		bare.metadata.snapshots = bare.metadata.snapshots.filter(({ name }) => name !== 'composers');
		expect(summarize([bare]).missingCells).toEqual(['composers']);
	});

	it('names a place cell that a state does not carry', () => {
		const bare = state(0, 0, '/en', null);
		bare.metadata.snapshots = bare.metadata.snapshots.filter(({ name }) => name !== 'place');
		expect(summarize([bare]).missingCells).toEqual(['place']);
	});

	it('names a cell whose value it cannot read', () => {
		const garbled = state(0, 0, '/en', null);
		garbled.metadata.snapshots = garbled.metadata.snapshots.map((snapshot) =>
			snapshot.name === 'composers' ? { ...snapshot, value: [{ thread: 7 }] } : snapshot
		);
		expect(summarize([garbled]).missingCells).toEqual(['composers']);
	});

	it('keeps every violation with its state and second', () => {
		const summary = summarize([
			state(0, 0, '/en', null),
			state(1, 2.5, '/en', { Click: {} }, [
				{ name: 'noUncaughtExceptions', violation: { False: 'planted uncaught exception' } }
			])
		]);
		expect(summary.violations).toEqual([
			{
				state: 1,
				second: 2.5,
				property: 'noUncaughtExceptions',
				text: '{"False":"planted uncaught exception"}'
			}
		]);
	});
});

describe('summarizeTrace on thread drafts', () => {
	it('counts a return that keeps the draft as a held comparison', () => {
		const summary = summarize([
			showing(0, [{ thread: THREAD, draft: 'zq/o' }]),
			showing(1, [{ thread: null, draft: '' }]),
			showing(2, [{ thread: THREAD, draft: 'zq/o and more' }])
		]);
		expect(summary).toMatchObject({ departures: 1, comparisons: 1, held: 1, openAtEnd: 0 });
	});

	it('counts a return that lost the draft as a comparison that failed', () => {
		const summary = summarize([
			showing(0, [{ thread: THREAD, draft: 'zq/o' }]),
			showing(1, [{ thread: OTHER_THREAD, draft: '' }]),
			showing(2, [{ thread: THREAD, draft: '' }])
		]);
		expect(summary).toMatchObject({ departures: 1, comparisons: 1, held: 0 });
	});

	it('drops the obligation when the document changes during the absence', () => {
		const summary = summarize([
			showing(0, [{ thread: THREAD, draft: 'zq/o' }]),
			showing(1, []),
			showing(2, [{ thread: THREAD, draft: '' }], DOCUMENT + 9000)
		]);
		expect(summary).toMatchObject({ departures: 1, dropped: 1, comparisons: 0 });
	});

	it('leaves an obligation open when the run ends during the absence', () => {
		const summary = summarize([showing(0, [{ thread: THREAD, draft: 'zq/o' }]), showing(1, [])]);
		expect(summary).toMatchObject({ departures: 1, comparisons: 0, openAtEnd: 1 });
	});

	it('opens no obligation for a blank draft or for two thread composers at once', () => {
		const summary = summarize([
			showing(0, [{ thread: THREAD, draft: '  ' }]),
			showing(1, []),
			showing(2, [
				{ thread: THREAD, draft: 'zq/o' },
				{ thread: OTHER_THREAD, draft: 'w9' }
			]),
			showing(3, [])
		]);
		expect(summary).toMatchObject({ departures: 0, openAtEnd: 0 });
	});

	it('opens no obligation for two composers of one thread', () => {
		const summary = summarize([
			showing(0, [
				{ thread: THREAD, draft: 'zq/o' },
				{ thread: THREAD, draft: 'zq/o' }
			]),
			showing(1, []),
			showing(2, [{ thread: THREAD, draft: 'zq/o' }])
		]);
		expect(summary).toMatchObject({ departures: 0, comparisons: 0 });
	});

	it('compares a return against the first composer of the thread', () => {
		const summary = summarize([
			showing(0, [{ thread: THREAD, draft: 'zq/o' }]),
			showing(1, []),
			showing(2, [
				{ thread: THREAD, draft: 'zq/o' },
				{ thread: THREAD, draft: '' }
			])
		]);
		expect(summary).toMatchObject({ comparisons: 1, held: 1 });
	});

	it('counts typing that changes a composer draft as an edit', () => {
		const typed = (index: number, draft: string) =>
			state(index, index, '/en?support=open', { TypeText: {} }, [], [{ thread: null, draft }]);
		expect(summarize([typed(0, ''), typed(1, 'zq'), typed(2, 'zq')]).composerEdits).toBe(1);
	});
});

describe('summarizeTrace on the admin support page', () => {
	const admin = (
		index: number,
		width: number,
		composers: Composer[],
		action: TraceState['metadata']['action'] = { Click: {} }
	) => {
		const shown = state(index, index, '/en/admin/support', action, [], composers);
		shown.metadata.snapshots.push({ name: 'viewport', value: width });
		return shown;
	};
	const stored = (
		shown: TraceState,
		files: Record<string, string[]>,
		sentFrom: string | null = null
	) => {
		shown.metadata.snapshots.push(
			{ name: 'storedFiles', value: files },
			{ name: 'sentFrom', value: sentFrom }
		);
		return shown;
	};

	it('counts a resize across a breakpoint that keeps the draft as a held layout comparison', () => {
		const summary = summarizeTrace(
			[
				admin(0, 1100, [{ thread: THREAD, draft: 'zq/o' }]),
				admin(1, 1366, [{ thread: THREAD, draft: 'zq/o' }], { SetViewport: {} })
			],
			ADMIN
		);
		expect(summary).toMatchObject({
			onSurfaceShare: 1,
			breakpointCrossings: 1,
			layoutComparisons: 1,
			layoutHeld: 1
		});
	});

	it('counts a resize that lost the draft as a layout comparison that failed', () => {
		const summary = summarizeTrace(
			[
				admin(0, 1100, [{ thread: THREAD, draft: 'zq/o' }]),
				admin(1, 1000, [{ thread: THREAD, draft: '' }], { SetViewport: {} })
			],
			ADMIN
		);
		expect(summary).toMatchObject({ layoutComparisons: 1, layoutHeld: 0 });
	});

	it('compares no layout when the width stays or the thread composer is gone', () => {
		const summary = summarizeTrace(
			[
				admin(0, 1100, [{ thread: THREAD, draft: 'zq/o' }]),
				admin(1, 1100, [{ thread: THREAD, draft: 'zq/o w9' }]),
				admin(2, 1200, [], { SetViewport: {} })
			],
			ADMIN
		);
		expect(summary).toMatchObject({ breakpointCrossings: 0, layoutComparisons: 0 });
	});

	it('counts a switch between the composers of two threads', () => {
		const summary = summarizeTrace(
			[
				admin(0, 1100, [{ thread: THREAD, draft: '' }]),
				admin(1, 1100, []),
				admin(2, 1100, [{ thread: OTHER_THREAD, draft: '' }]),
				admin(3, 1100, [{ thread: THREAD, draft: '' }])
			],
			ADMIN
		);
		expect(summary.threadSwitches).toBe(2);
	});

	it('counts a return that shows every stored file of the thread as a held file comparison', () => {
		const summary = summarizeTrace(
			[
				stored(admin(0, 1100, [{ thread: THREAD, draft: '', files: [FILE_NAME] }]), {
					[THREAD]: [FILE_NAME]
				}),
				stored(admin(1, 1100, [{ thread: OTHER_THREAD, draft: '' }]), { [THREAD]: [FILE_NAME] }),
				stored(admin(2, 1100, [{ thread: THREAD, draft: '', files: [FILE_NAME] }]), {
					[THREAD]: [FILE_NAME]
				})
			],
			ADMIN
		);
		expect(summary).toMatchObject({ fileComparisons: 1, fileHeld: 1 });
	});

	it('counts a return without the chip of a stored file as a file comparison that failed', () => {
		const summary = summarizeTrace(
			[
				stored(admin(0, 1100, [{ thread: THREAD, draft: '', files: [FILE_NAME] }]), {
					[THREAD]: [FILE_NAME]
				}),
				stored(admin(1, 1100, [{ thread: OTHER_THREAD, draft: '' }]), { [THREAD]: [FILE_NAME] }),
				stored(admin(2, 1100, [{ thread: THREAD, draft: '' }]), { [THREAD]: [FILE_NAME] })
			],
			ADMIN
		);
		expect(summary).toMatchObject({ fileComparisons: 1, fileHeld: 0 });
	});

	const KEPT = { [THREAD]: [FILE_NAME] };
	const away = () => [
		stored(admin(0, 1100, [{ thread: THREAD, draft: 'zq/o', files: [FILE_NAME] }]), KEPT),
		stored(admin(1, 1100, [{ thread: OTHER_THREAD, draft: '' }]), KEPT)
	];

	it.each([null, OTHER_THREAD])(
		'fails a return without the draft and the file when the send came from %s',
		(sentFrom) => {
			const summary = summarizeTrace(
				[...away(), stored(admin(2, 1100, [{ thread: THREAD, draft: '' }]), KEPT, sentFrom)],
				ADMIN
			);
			expect(summary).toMatchObject({
				comparisons: 1,
				held: 0,
				fileComparisons: 1,
				fileHeld: 0
			});
		}
	);

	it('compares no draft that the returning thread sent itself', () => {
		const summary = summarizeTrace(
			[...away(), stored(admin(2, 1100, [{ thread: THREAD, draft: '' }]), {}, THREAD)],
			ADMIN
		);
		expect([summary.comparisons, summary.fileComparisons]).toEqual([0, 0]);
	});

	it('fails a stored file without its chip also when the returning thread sent', () => {
		const summary = summarizeTrace(
			[...away(), stored(admin(2, 1100, [{ thread: THREAD, draft: '' }]), KEPT, THREAD)],
			ADMIN
		);
		expect(summary).toMatchObject({ comparisons: 0, fileComparisons: 1, fileHeld: 0 });
	});

	it('compares no files on a return after the stored list emptied or the document changed', () => {
		const sent = summarizeTrace(
			[
				stored(admin(0, 1100, [{ thread: THREAD, draft: '', files: [FILE_NAME] }]), {
					[THREAD]: [FILE_NAME]
				}),
				stored(admin(1, 1100, [{ thread: OTHER_THREAD, draft: '' }]), {}),
				stored(admin(2, 1100, [{ thread: THREAD, draft: '' }]), {})
			],
			ADMIN
		);
		const reloaded = summarizeTrace(
			[
				stored(admin(0, 1100, [{ thread: THREAD, draft: '', files: [FILE_NAME] }]), {
					[THREAD]: [FILE_NAME]
				}),
				stored(admin(1, 1100, [{ thread: OTHER_THREAD, draft: '' }]), { [THREAD]: [FILE_NAME] }),
				stored(
					state(
						2,
						2,
						'/en/admin/support',
						{ Click: {} },
						[],
						[{ thread: THREAD, draft: '' }],
						DOCUMENT + 1
					),
					{
						[THREAD]: [FILE_NAME]
					}
				)
			],
			ADMIN
		);
		expect([sent.fileComparisons, reloaded.fileComparisons]).toEqual([0, 0]);
	});

	it('names the cells of the admin page only on that surface', () => {
		const bare = state(0, 0, '/en/admin/support', null);
		expect(summarizeTrace([bare], ADMIN).missingCells).toEqual([
			'sentFrom',
			'storedFiles',
			'viewport'
		]);
		expect(summarize([bare]).missingCells).toEqual([]);
	});
});

describe('showsEveryFile', () => {
	it('needs a chip of its own for each stored file', () => {
		expect(showsEveryFile([FILE_NAME], [FILE_NAME, FILE_NAME])).toBe(false);
		expect(showsEveryFile([FILE_NAME, FILE_NAME], [FILE_NAME, FILE_NAME])).toBe(true);
	});

	it('refuses a chip whose name only contains the stored name', () => {
		expect(showsEveryFile([`old-${FILE_NAME}`], [FILE_NAME])).toBe(false);
	});
});

describe('writeAttachmentFixture', () => {
	const inDirectory = (check: (fixture: string, directory: string) => void) => {
		const directory = mkdtempSync(path.join(tmpdir(), 'bombadil-fixture-test-'));
		try {
			check(path.join(directory, 'fixture.txt'), directory);
		} finally {
			rmSync(directory, { recursive: true });
		}
	};

	it('writes the fixture where no file exists', () =>
		inDirectory((fixture) => {
			writeAttachmentFixture(fixture, ATTACHMENT_FIXTURE.text);
			expect(readFileSync(fixture, 'utf8')).toBe(ATTACHMENT_FIXTURE.text);
		}));

	it('reuses a fixture that an earlier run wrote', () =>
		inDirectory((fixture) => {
			writeFileSync(fixture, ATTACHMENT_FIXTURE.text);
			writeAttachmentFixture(fixture, ATTACHMENT_FIXTURE.text);
			expect(readFileSync(fixture, 'utf8')).toBe(ATTACHMENT_FIXTURE.text);
		}));

	it('stops and keeps an unrelated file at the fixture path', () =>
		inDirectory((fixture) => {
			writeFileSync(fixture, 'kept');
			expect(() => writeAttachmentFixture(fixture, ATTACHMENT_FIXTURE.text)).toThrow(
				'is not the attachment fixture'
			);
			expect(readFileSync(fixture, 'utf8')).toBe('kept');
		}));

	it('stops and keeps a symbolic link and its target at the fixture path', () =>
		inDirectory((fixture, directory) => {
			const target = path.join(directory, 'target.txt');
			writeFileSync(target, ATTACHMENT_FIXTURE.text);
			symlinkSync(target, fixture);
			expect(() => writeAttachmentFixture(fixture, ATTACHMENT_FIXTURE.text)).toThrow(
				'is not the attachment fixture'
			);
			expect(lstatSync(fixture).isSymbolicLink()).toBe(true);
			expect(readFileSync(target, 'utf8')).toBe(ATTACHMENT_FIXTURE.text);
		}));
});

describe('bombadilCookie', () => {
	it('keeps HttpOnly, Path and a value that ends in = and drops what Bombadil refuses', () => {
		expect(
			bombadilCookie(
				'better-auth.session_token=YWJj=; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax'
			)
		).toBe('better-auth.session_token=YWJj=; Path=/; HttpOnly');
	});

	it('drops a cookie without a value', () => {
		expect(bombadilCookie('better-auth.convex_jwt=; Max-Age=0; Path=/')).toBeUndefined();
	});
});

describe('redactCookies', () => {
	it('replaces the value of each cookie wherever a log shows it', () => {
		expect(
			redactCookies('--cookie a=xyz.1; HttpOnly --cookie b=Q+/= then xyz.1', [
				'a=xyz.1; HttpOnly',
				'b=Q+/='
			])
		).toBe('--cookie a=<redacted>; HttpOnly --cookie b=<redacted> then <redacted>');
	});

	it('replaces a quoted value also where a log shows it without quotes', () => {
		expect(
			redactCookies('--cookie session=YWJj=; Path=/; HttpOnly', ['session="YWJj="; HttpOnly'])
		).toBe('--cookie session=<redacted>; Path=/; HttpOnly');
	});
});

describe('bombadilHeading', () => {
	it('reads the heading through terminal styling', () => {
		expect(
			bombadilHeading('00:01.000 Waiting\n\n\u001b[1mTest finished after time limit!\u001b[0m\n')
		).toBe('Test finished after time limit!');
	});
});

describe('classifyRun without a plant', () => {
	it('completes a full, explored run', () => {
		expect(classifyRun(facts({}))).toEqual({ outcome: 'completed' });
	});

	it('keeps a finding when the dev server reloaded the page', () => {
		expect(classifyRun(facts({ exitCode: 2, reloaded: true }))).toEqual({ outcome: 'finding' });
	});

	it('voids a clean run in which the dev server reloaded the page', () => {
		expect(classifyRun(facts({ reloaded: true }))).toEqual({ outcome: 'void' });
	});

	it('refuses exit 0 that ended before the time limit', () => {
		expect(classifyRun(facts({ heading: 'Test finished with all properties definite' }))).toEqual({
			outcome: 'harness-error',
			reason: 'wrong-heading'
		});
	});

	it('refuses a run that stopped capturing states early', () => {
		expect(classifyRun(facts({ summary: { ...clean, spanSeconds: 143 } }))).toEqual({
			outcome: 'harness-error',
			reason: 'short-span'
		});
	});

	it.each([{ comparisons: 9 }, { composerEdits: 9 }])(
		'refuses a run below a minimum: %o',
		(short) => {
			expect(classifyRun(facts({ summary: { ...clean, ...short } }))).toEqual({
				outcome: 'harness-error',
				reason: 'under-explored'
			});
		}
	);

	it.each([
		{ threadSwitches: 1 },
		{ breakpointCrossings: 4 },
		{ layoutComparisons: 0 },
		{ fileComparisons: 0 }
	])('refuses an admin support run below a minimum: %o', (short) => {
		const explored = {
			...clean,
			threadSwitches: 9,
			breakpointCrossings: 9,
			layoutComparisons: 9,
			fileComparisons: 9
		};
		const minimumsPer180Seconds = ADMIN.minimumsPer180Seconds;
		expect(classifyRun(facts({ minimumsPer180Seconds, summary: explored }))).toEqual({
			outcome: 'completed'
		});
		expect(
			classifyRun(facts({ minimumsPer180Seconds, summary: { ...explored, ...short } }))
		).toEqual({ outcome: 'harness-error', reason: 'under-explored' });
	});

	it('scales the minimums with the time limit', () => {
		const short = {
			...clean,
			spanSeconds: 58,
			surfaceActions: 210,
			launcherToggles: 9,
			typedTexts: 10,
			composerEdits: 4,
			comparisons: 4
		};
		expect(classifyRun(facts({ limitSeconds: 60, summary: short }))).toEqual({
			outcome: 'completed'
		});
	});

	it('refuses a run with a missing cell', () => {
		expect(
			classifyRun(facts({ summary: { ...clean, missingCells: ['reportedClientErrors'] } }))
		).toEqual({
			outcome: 'harness-error',
			reason: 'missing-cell'
		});
	});

	it('reports a Bombadil error', () => {
		expect(classifyRun(facts({ exitCode: 1 }))).toEqual({
			outcome: 'harness-error',
			reason: 'bombadil-error'
		});
	});
});

describe('classifyRun with a plant', () => {
	const reported = plant('noReportedClientErrors');
	const marked = `{"False":"Error: ${reported.marker}"}`;

	it('finds the plant beside another property in the same state', () => {
		const summary = {
			...clean,
			violations: [violation(15, 'noUncaughtExceptions'), violation(15, reported.name, marked)]
		};
		expect(classifyRun(facts({ exitCode: 2, plant: reported, summary }))).toEqual({
			outcome: 'plant-found'
		});
	});

	it('finds the plant in a run with a reload line', () => {
		const summary = { ...clean, violations: [violation(15, reported.name, marked)] };
		expect(classifyRun(facts({ exitCode: 2, reloaded: true, plant: reported, summary }))).toEqual({
			outcome: 'plant-found'
		});
	});

	it('refuses a first violating state that names only another property', () => {
		const summary = { ...clean, violations: [violation(9, 'noUnhandledPromiseRejections')] };
		expect(classifyRun(facts({ exitCode: 2, plant: reported, summary }))).toEqual({
			outcome: 'harness-error',
			reason: 'plant-wrong-property'
		});
	});

	it('refuses the plant property without its marker', () => {
		const summary = { ...clean, violations: [violation(15, reported.name)] };
		expect(classifyRun(facts({ exitCode: 2, plant: reported, summary }))).toEqual({
			outcome: 'harness-error',
			reason: 'plant-wrong-property'
		});
	});

	it('accepts a plant without a marker on its property alone', () => {
		const unmarked: Plant = { name: 'threadKeepsItsDraft', mode: 'stop' };
		const summary = { ...clean, violations: [violation(375, unmarked.name)] };
		expect(classifyRun(facts({ exitCode: 2, plant: unmarked, summary }))).toEqual({
			outcome: 'plant-found'
		});
	});

	it('misses a plant when the run ends without a violation', () => {
		expect(classifyRun(facts({ plant: reported }))).toEqual({
			outcome: 'harness-error',
			reason: 'plant-missed'
		});
	});

	it('finds a collecting plant among all violations at the time limit', () => {
		const collecting: Plant = { name: 'layoutKeepsTheDraft', mode: 'collect' };
		const summary = {
			...clean,
			spanSeconds: 176,
			violations: [violation(40, 'threadKeepsItsDraft'), violation(700, collecting.name)]
		};
		const heading = 'Test finished after time limit, finding 2 violations!';
		expect(classifyRun(facts({ exitCode: 2, heading, plant: collecting, summary }))).toEqual({
			outcome: 'plant-found'
		});
	});

	it('refuses a collecting plant run that stopped at its first violation', () => {
		const collecting: Plant = { name: 'layoutKeepsTheDraft', mode: 'collect' };
		const summary = { ...clean, spanSeconds: 176, violations: [violation(700, collecting.name)] };
		const heading = 'Test finished, finding 1 violation!';
		expect(classifyRun(facts({ exitCode: 2, heading, plant: collecting, summary }))).toEqual({
			outcome: 'harness-error',
			reason: 'wrong-heading'
		});
	});

	it('refuses a collecting plant run that ended short', () => {
		const collecting: Plant = { name: 'layoutKeepsTheDraft', mode: 'collect' };
		const summary = { ...clean, spanSeconds: 90, violations: [violation(700, collecting.name)] };
		const heading = 'Test finished after time limit, finding 1 violation!';
		expect(classifyRun(facts({ exitCode: 2, heading, plant: collecting, summary }))).toEqual({
			outcome: 'harness-error',
			reason: 'short-span'
		});
	});
});

async function earlyFailure(testPort: string, args: readonly string[] = []) {
	const run = await promisify(execFile)(
		'bun',
		[path.join(import.meta.dirname, 'ui-properties.ts'), ...args],
		{
			env: { ...process.env, TEST_VITE_PORT: testPort }
		}
	).then(
		() => ({ code: 0, stdout: '' }),
		(failure: { code: number; stdout: string }) => failure
	);
	const runDir = /^Run directory: (.+)$/m.exec(run.stdout)?.[1];
	if (!runDir) throw new Error(`no run directory in:\n${run.stdout}`);
	try {
		return {
			code: run.code,
			summary: JSON.parse(readFileSync(path.join(runDir, 'summary.json'), 'utf8')),
			error: readFileSync(path.join(runDir, 'error.log'), 'utf8')
		};
	} finally {
		rmSync(runDir, { recursive: true });
	}
}

describe('the wait for the stack of a run', () => {
	it('outlasts the start and the deploy of the local backend', () => {
		const { env, readyDeadlineMs } = localStack({}, 4173);
		expect(readyDeadlineMs).toBeGreaterThan(60_000 + Number(env.LOCAL_CONVEX_DEPLOY_TIMEOUT_MS));
	});

	it('grows with the deploy time a developer allows', () => {
		const { env, readyDeadlineMs } = localStack({ LOCAL_CONVEX_DEPLOY_TIMEOUT_MS: '900000' }, 4173);
		expect(env.LOCAL_CONVEX_DEPLOY_TIMEOUT_MS).toBe('900000');
		expect(readyDeadlineMs).toBeGreaterThan(60_000 + 900_000);
	});
});

describe('the browser of a run', () => {
	const suffix = process.platform === 'win32' ? '.exe' : '';

	function withBrowsers(
		check: (browsers: { onPath: string; empty: string; playwright: string }) => void
	) {
		const directory = mkdtempSync(path.join(tmpdir(), 'ui-properties-browser-'));
		const onPath = path.join(directory, 'bin');
		const empty = path.join(directory, 'empty');
		const playwright = path.join(directory, `playwright${suffix}`);
		mkdirSync(onPath);
		mkdirSync(empty);
		for (const file of [path.join(onPath, `chromium${suffix}`), playwright]) {
			writeFileSync(file, '');
			chmodSync(file, 0o755);
		}
		try {
			check({ onPath, empty, playwright });
		} finally {
			rmSync(directory, { recursive: true });
		}
	}

	it('is the Chromium of Playwright when the search path has none', () => {
		withBrowsers(({ empty, playwright }) => {
			expect(browserEnv({ PATH: empty }, playwright)).toEqual({ CHROME: playwright });
		});
	});

	it('stays the one the developer chose or has in the search path', () => {
		withBrowsers(({ onPath, empty, playwright }) => {
			expect(browserEnv({ PATH: [empty, onPath].join(path.delimiter) }, playwright)).toEqual({});
			expect(browserEnv({ PATH: empty, CHROME: '/opt/chrome' }, playwright)).toEqual({});
		});
	});

	it('is left to Bombadil when Playwright has none installed', () => {
		withBrowsers(({ empty }) => {
			expect(browserEnv({ PATH: empty }, path.join(empty, 'chrome'))).toEqual({});
		});
	});

	it('names the install command when Bombadil finds none', () => {
		expect(missingBrowser('Error: failed to locate chromium/chrome executable\n')).toContain(
			'bunx playwright install chromium'
		);
		expect(missingBrowser('Test finished after time limit!')).toBeNull();
	});
});

describe('a walk without a next action', () => {
	const log = [
		'00:10.123 Going back',
		'00:10.352 Waiting',
		'Error: no actions available',
		'error: "bombadil" exited with code 1',
		''
	].join('\n');

	it('names the page it ended on and the specification to extend', () => {
		const last = state(57, 10.6, '/en?support=open', 'Wait');
		const message = deadEnd(log, [last], WIDGET.specification);
		expect(message).toContain(`state 57 on ${ORIGIN}/en?support=open`);
		expect(message).toContain('e2e/properties/support-widget.ts');
	});

	it('is told apart from another Bombadil error and from typed text', () => {
		const typed = '00:08.592 Typing "Error: no actions available"\n';
		expect(deadEnd(`${typed}Error: browser closed\n`, [], WIDGET.specification)).toBeNull();
	});
});

describe('a run that fails before Bombadil starts', () => {
	it('writes summary.json with port-taken and exit 1 when anything answers on the test port', async () => {
		const server = createServer((_, response) => {
			response.statusCode = 404;
			response.end();
		});
		await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
		const { port } = server.address() as AddressInfo;
		try {
			const { code, summary } = await earlyFailure(String(port));
			expect(code).toBe(1);
			expect(summary).toMatchObject({
				outcome: 'harness-error',
				reason: 'port-taken',
				exitCode: 1,
				bombadilExitCode: null
			});
		} finally {
			server.close();
		}
	});

	it('writes summary.json with the reason unexpected when an error has no harness reason', async () => {
		const { code, summary } = await earlyFailure('not-a-port');
		expect(code).toBe(1);
		expect(summary).toMatchObject({ outcome: 'harness-error', reason: 'unexpected', exitCode: 1 });
	});

	it('copies the checkout given last, so a developer can replace the one in package.json', async () => {
		const directory = mkdtempSync(path.join(tmpdir(), 'ui-properties-checkout-'));
		const first = path.join(directory, 'first');
		const last = path.join(directory, 'last');
		const server = createServer();
		await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
		const { port } = server.address() as AddressInfo;
		await new Promise((closed) => server.close(closed));
		try {
			const { code, error } = await earlyFailure(String(port), [
				...['--checkout', first],
				...['--plant', PLANTS[0]!.name],
				...['--checkout', last]
			]);
			expect(code).toBe(1);
			expect(error).toContain(`${last} is not the top of a Git checkout`);
		} finally {
			rmSync(directory, { recursive: true });
		}
	});
});

describe('preparePlantTree', () => {
	const PATCH = [
		'diff --git a/src/state.txt b/src/state.txt',
		'--- a/src/state.txt',
		'+++ b/src/state.txt',
		'@@ -1 +1 @@',
		'-kept',
		'+lost',
		''
	].join('\n');

	const write = (file: string, text: string) => {
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, text);
	};

	const committedCheckout = async (directory: string, member: string) => {
		const checkout = path.join(directory, 'checkout');
		const app = path.join(checkout, member);
		const manifest = { name: 'fixture', private: true };
		if (member === '') {
			write(path.join(checkout, 'package.json'), JSON.stringify(manifest));
		} else {
			write(
				path.join(checkout, 'package.json'),
				JSON.stringify({ ...manifest, workspaces: ['apps/*', 'packages/*'] })
			);
			write(
				path.join(checkout, 'packages', 'lib', 'package.json'),
				JSON.stringify({ name: '@repo/lib', version: '0.0.0' })
			);
			write(
				path.join(app, 'package.json'),
				JSON.stringify({ name: 'web', private: true, dependencies: { '@repo/lib': 'workspace:*' } })
			);
		}
		write(path.join(checkout, '.gitignore'), 'node_modules\n');
		write(path.join(app, 'src', 'state.txt'), 'kept\n');
		write(path.join(app, 'e2e', 'properties', 'plants', 'lost.patch'), PATCH);
		const run = (command: string, args: string[]) =>
			promisify(execFile)(command, args, { cwd: checkout });
		await run('bun', ['install']);
		await run('git', ['init', '--quiet']);
		await run('git', ['add', '--all']);
		await run('git', [
			'-c',
			'user.name=Fixture',
			'-c',
			'user.email=fixture@example.com',
			'-c',
			'commit.gpgsign=false',
			'commit',
			'--quiet',
			'--message',
			'Fixture'
		]);
		return { checkout, app };
	};

	const inDirectory = async (check: (directory: string, tree: string) => Promise<void>) => {
		const directory = mkdtempSync(path.join(tmpdir(), 'plant-tree-test-'));
		try {
			const tree = path.join(directory, 'tree');
			mkdirSync(tree);
			await check(directory, tree);
		} finally {
			rmSync(directory, { recursive: true });
		}
	};
	const signal = () => AbortSignal.timeout(60_000);

	it.each(['', path.join('apps', 'web')])(
		'installs the whole checkout and plants the app at %j',
		(member) =>
			inDirectory(async (directory, tree) => {
				const { checkout, app } = await committedCheckout(directory, member);
				const appTree = await preparePlantTree(app, checkout, 'lost', signal(), tree);
				expect(appTree).toBe(path.join(tree, member));
				expect(readFileSync(path.join(appTree, 'src', 'state.txt'), 'utf8')).toBe('lost\n');
				if (member !== '') {
					expect(
						existsSync(path.join(appTree, 'node_modules', '@repo', 'lib', 'package.json'))
					).toBe(true);
				}
			}),
		60_000
	);

	it(
		'refuses a workspace app as its own checkout and archives nothing',
		() =>
			inDirectory(async (directory, tree) => {
				const { app } = await committedCheckout(directory, path.join('apps', 'web'));
				await expect(preparePlantTree(app, app, 'lost', signal(), tree)).rejects.toThrow(
					'is not the top of a Git checkout'
				);
				expect(readdirSync(tree)).toEqual([]);
			}),
		60_000
	);

	it(
		'refuses an app that a nested clone at the same HEAD holds',
		() =>
			inDirectory(async (directory, tree) => {
				const { checkout } = await committedCheckout(directory, path.join('apps', 'web'));
				const clone = path.join(checkout, 'vendor', 'copy');
				await promisify(execFile)('git', ['clone', '--quiet', checkout, clone]);
				await expect(
					preparePlantTree(path.join(clone, 'apps', 'web'), checkout, 'lost', signal(), tree)
				).rejects.toThrow('is a Git checkout inside');
				expect(readdirSync(tree)).toEqual([]);
			}),
		60_000
	);

	it(
		'refuses an app outside the given checkout',
		() =>
			inDirectory(async (directory, tree) => {
				const { checkout } = await committedCheckout(directory, path.join('apps', 'web'));
				const elsewhere = path.join(directory, 'elsewhere');
				mkdirSync(elsewhere);
				await expect(preparePlantTree(elsewhere, checkout, 'lost', signal(), tree)).rejects.toThrow(
					'is not inside the checkout'
				);
				expect(readdirSync(tree)).toEqual([]);
			}),
		60_000
	);
});
