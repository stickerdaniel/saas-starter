import { execFile } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
	bombadilHeading,
	classifyRun,
	parseTraceLine,
	PLANTS,
	summarizeTrace,
	type Plant,
	type RunFacts,
	type TraceState,
	type TraceSummary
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
		snapshots: [{ index: 1, name: 'reportedClientErrors', value: [], time: 1796302893823200 }],
		violations: []
	},
	payload_bytes: 37378
});

function state(
	index: number,
	second: number,
	url: string,
	action: TraceState['metadata']['action'],
	violations: TraceState['metadata']['violations'] = []
): TraceState {
	return {
		index,
		metadata: {
			timestamp: 1_796_302_893_000_000 + second * 1e6,
			action,
			state: { url: `${ORIGIN}${url}` },
			snapshots: [{ name: 'reportedClientErrors', value: [] }],
			violations
		}
	};
}

const clean: TraceSummary = {
	states: 1245,
	spanSeconds: 163.8,
	onSurfaceShare: 0.998,
	surfaceActions: 1200,
	launcherToggles: 76,
	typedTexts: 72,
	missingCells: [],
	violations: []
};

const facts = (overrides: Partial<RunFacts>): RunFacts => ({
	exitCode: 0,
	heading: 'Test finished after time limit!',
	reloaded: false,
	limitSeconds: 180,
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
		const summary = summarizeTrace([parseTraceLine(RECORDED_LINE)]);
		expect(summary).toMatchObject({ states: 1, onSurfaceShare: 1, missingCells: [] });
	});

	it('counts actions on the surface, launcher toggles and typed texts', () => {
		const summary = summarizeTrace([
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
		bare.metadata.snapshots = [];
		expect(summarizeTrace([bare]).missingCells).toEqual(['reportedClientErrors']);
	});

	it('keeps every violation with its state and second', () => {
		const summary = summarizeTrace([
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

	it('records a finding on exit 2', () => {
		expect(classifyRun(facts({ exitCode: 2 }))).toEqual({ outcome: 'finding' });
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

	it('refuses a run below a minimum', () => {
		expect(classifyRun(facts({ summary: { ...clean, typedTexts: 29 } }))).toEqual({
			outcome: 'harness-error',
			reason: 'under-explored'
		});
	});

	it('scales the minimums with the time limit', () => {
		const short = {
			...clean,
			spanSeconds: 58,
			surfaceActions: 210,
			launcherToggles: 9,
			typedTexts: 10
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

	it('finds the plant in the first violating state, with its marker', () => {
		const summary = { ...clean, violations: [violation(15, reported.name, marked)] };
		expect(classifyRun(facts({ exitCode: 2, plant: reported, summary }))).toEqual({
			outcome: 'plant-found'
		});
	});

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

async function summaryOfEarlyFailure(testPort: string) {
	const run = await promisify(execFile)(
		'bun',
		[path.join(import.meta.dirname, 'ui-properties.ts')],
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
			summary: JSON.parse(readFileSync(path.join(runDir, 'summary.json'), 'utf8'))
		};
	} finally {
		rmSync(runDir, { recursive: true });
	}
}

describe('a run that fails before Bombadil starts', () => {
	it('writes summary.json with port-taken and exit 1 when anything answers on the test port', async () => {
		const server = createServer((_, response) => {
			response.statusCode = 404;
			response.end();
		});
		await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
		const { port } = server.address() as AddressInfo;
		try {
			const { code, summary } = await summaryOfEarlyFailure(String(port));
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
		const { code, summary } = await summaryOfEarlyFailure('not-a-port');
		expect(code).toBe(1);
		expect(summary).toMatchObject({ outcome: 'harness-error', reason: 'unexpected', exitCode: 1 });
	});
});
