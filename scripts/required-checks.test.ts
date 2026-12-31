import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
	ALWAYS_REPORTED_JOBS,
	OWN_WORKFLOW,
	PREVIEW_STATUSES,
	evaluate,
	report,
	type CheckRun,
	type CommitStatus,
	type HeadChecks,
	type WorkflowRun
} from './required-checks';
import pullRequest2087 from './__fixtures__/required-checks/pull-request-2087.json';

let nextId = 145400000000;

function run(
	name: string,
	file: string,
	conclusion: WorkflowRun['conclusion'],
	options: { created?: string; status?: string; suite?: number } = {}
): WorkflowRun {
	return {
		id: (nextId += 1),
		name,
		path: file.startsWith('dynamic/') ? file : `.github/workflows/${file}`,
		status: options.status ?? 'completed',
		conclusion,
		created_at: options.created ?? '2026-12-04T21:47:00Z',
		updated_at: options.created ?? '2026-12-04T21:47:00Z',
		check_suite_id: options.suite ?? (nextId += 1)
	};
}

function job(
	owner: WorkflowRun,
	name: string,
	conclusion: CheckRun['conclusion'],
	status = 'completed'
): CheckRun {
	return {
		id: (nextId += 1),
		name,
		status,
		conclusion,
		completed_at: status === 'completed' ? '2026-12-04T22:12:00Z' : null,
		app: { slug: 'github-actions' },
		check_suite: { id: owner.check_suite_id }
	};
}

function app(
	slug: string,
	name: string,
	conclusion: CheckRun['conclusion'],
	status = 'completed'
): CheckRun {
	return {
		id: (nextId += 1),
		name,
		status,
		conclusion,
		completed_at: status === 'completed' ? '2026-12-04T22:12:00Z' : null,
		app: { slug },
		check_suite: { id: (nextId += 1) }
	};
}

const reported = (context: string, state: CommitStatus['state']): CommitStatus => ({
	context,
	state,
	updated_at: '2026-12-04T22:04:52Z'
});

const staticChecks = run('Static Checks', 'static-checks.yml', 'success');
const metadata = run('PR Title', 'check-pr-title.yml', 'success', {
	created: '2026-12-04T21:47:01Z'
});
const reducedExport = run('Reduced Export', 'reduced-export.yml', 'success');
const codeql = run('PR #1769', 'dynamic/github-code-scanning/codeql', 'success');
const deploy = run('Deploy', 'deploy.yml', 'success');

function greenHead(): HeadChecks {
	return {
		runs: [staticChecks, metadata, reducedExport, codeql, deploy],
		checkRuns: [
			...ALWAYS_REPORTED_JOBS.map((name) =>
				job(name === 'PR Title' ? metadata : staticChecks, name, 'success')
			),
			job(reducedExport, 'Export Without Tests', 'success'),
			job(reducedExport, 'Created Project With Tests', 'success'),
			job(codeql, 'Analyze (javascript-typescript)', 'success'),
			job(deploy, 'Fork preview', 'skipped'),
			job(deploy, 'Preview / Deploy pr-1769', 'success'),
			app('github-advanced-security', 'CodeQL', 'success'),
			app('macroscopeapp', 'Macroscope - Correctness Check', 'skipped')
		],
		statuses: [reported('E2E Tests', 'success'), reported('Lighthouse', 'success')]
	};
}

const previews = { previewTests: true, now: Date.parse('2026-12-31T00:00:00Z') };

describe('required verdict', () => {
	it('passes when every check passed or skipped', () => {
		expect(evaluate(greenHead(), previews).state).toBe('success');
	});

	it('fails on the checks PR 1769 merged with', () => {
		const head = greenHead();
		const failedExport = { ...reducedExport, conclusion: 'failure' as const };
		head.runs = [staticChecks, metadata, failedExport, codeql, deploy];
		head.checkRuns = head.checkRuns.map((check) =>
			['Export Without Tests', 'Created Project With Tests', 'CodeQL'].includes(check.name)
				? { ...check, conclusion: 'failure' }
				: check
		);
		expect(evaluate(head, previews)).toEqual({
			state: 'failure',
			description: 'Failed: Export Without Tests, Created Project With Tests, CodeQL'
		});
	});

	it.each(['cancelled', 'timed_out', 'action_required', 'startup_failure'] as const)(
		'fails when a workflow run ended %s',
		(conclusion) => {
			const head = greenHead();
			head.runs.push(run('Windows Process Lifecycle', 'windows-process-lifecycle.yml', conclusion));
			expect(evaluate(head, previews)).toMatchObject({
				state: 'failure',
				description: 'Failed: Windows Process Lifecycle'
			});
		}
	);

	it('fails on a failed job even when its run concluded success', () => {
		const head = greenHead();
		head.checkRuns.push(job(staticChecks, 'Type Check', 'failure'));
		expect(evaluate(head, previews).description).toBe('Failed: Type Check');
	});

	it.each(['failure', 'error'] as const)('fails on a %s commit status', (state) => {
		const head = greenHead();
		head.statuses = [reported('E2E Tests', 'success'), reported('Lighthouse', state)];
		expect(evaluate(head, previews).state).toBe('failure');
	});

	it('fails on a timed out third-party check', () => {
		const head = greenHead();
		head.checkRuns.push(
			app('socket-security', 'Socket Security: Pull Request Alerts', 'timed_out')
		);
		expect(evaluate(head, previews).state).toBe('failure');
	});

	it('judges a workflow by its newest run on the commit', () => {
		const head = greenHead();
		const older = run('PR Title', 'check-pr-title.yml', 'cancelled', {
			created: '2026-12-04T22:11:32Z'
		});
		const newer = run('PR Title', 'check-pr-title.yml', 'success', {
			created: '2026-12-04T22:11:51Z'
		});
		head.runs.push(older, newer);
		head.checkRuns.push(job(older, 'PR Title', 'cancelled'), job(newer, 'PR Title', 'success'));
		expect(evaluate(head, previews).state).toBe('success');

		head.runs = head.runs.filter((each) => each !== newer);
		expect(evaluate(head, previews).state).toBe('failure');
	});

	it.each(['first', 'last'] as const)(
		'judges two runs of the same second by the later one, with the cancelled run listed %s',
		(place) => {
			const head = greenHead();
			const cancelled = run('Changelog', 'changelog.yml', 'cancelled');
			const passed = run('Changelog', 'changelog.yml', 'success');
			head.runs.push(...(place === 'first' ? [cancelled, passed] : [passed, cancelled]));
			head.checkRuns.push(
				job(cancelled, 'Changelog', 'cancelled'),
				job(passed, 'Changelog', 'success')
			);
			expect(evaluate(head, previews).state).toBe('success');
		}
	);

	it('keeps a failed run when a later sibling run of the workflow skips', () => {
		const head = greenHead();
		const failedDeploy = run('Deploy', 'deploy.yml', 'failure', {
			created: '2026-12-16T00:00:00Z'
		});
		const skippedTarget = run('Deploy', 'deploy.yml', 'skipped', {
			created: '2026-12-16T00:00:01Z'
		});
		head.runs = [staticChecks, metadata, reducedExport, codeql, failedDeploy, skippedTarget];
		head.checkRuns.push(job(failedDeploy, 'Production shape / Deploy shape', 'failure'));
		expect(evaluate(head, previews)).toEqual({
			state: 'failure',
			description: 'Failed: Production shape / Deploy shape'
		});
	});

	it('passes when a newer run of the workflow passes after a cancelled manual run', () => {
		const head = greenHead();
		const dispatched = run('Deploy', 'deploy.yml', 'cancelled', {
			created: '2026-12-04T21:40:00Z'
		});
		head.runs.push(dispatched);
		head.checkRuns.push(job(dispatched, 'Production / Deploy prod', 'cancelled'));

		expect(evaluate(head, previews).state).toBe('success');
	});

	it('judges a rerun job by its newest attempt', () => {
		const head = greenHead();
		head.checkRuns.push(
			job(staticChecks, 'Unit Tests (app 4/12)', 'failure'),
			job(staticChecks, 'Unit Tests (app 4/12)', 'success')
		);
		expect(evaluate(head, previews).state).toBe('success');
	});

	it('waits for a workflow run that has not finished', () => {
		const head = greenHead();
		head.runs.push(
			run('Reduced Export', 'reduced-export.yml', null, {
				status: 'in_progress',
				created: '2026-12-04T23:00:00Z'
			})
		);
		expect(evaluate(head, previews)).toEqual({
			state: 'pending',
			description: 'Waiting for: Reduced Export'
		});
	});

	it('waits for a third-party check in progress', () => {
		const head = greenHead();
		head.checkRuns = head.checkRuns.map((check) =>
			check.name === 'Macroscope - Correctness Check'
				? { ...check, status: 'in_progress', conclusion: null }
				: check
		);
		expect(evaluate(head, previews).state).toBe('pending');
	});

	it('waits for a job every pull request reports, even when its workflow was removed', () => {
		const head = greenHead();
		head.runs = head.runs.filter((each) => each !== staticChecks);
		head.checkRuns = head.checkRuns.filter(
			(check) => check.check_suite?.id !== staticChecks.check_suite_id
		);
		expect(evaluate(head, previews)).toMatchObject({ state: 'pending' });
		expect(evaluate(head, previews).description).toContain('Lint & Format');
	});

	it('waits for E2E Tests before it reports', () => {
		const head = greenHead();
		head.statuses = [reported('Lighthouse', 'success')];
		expect(evaluate(head, previews).description).toBe('Waiting for: E2E Tests');
		head.statuses.push(reported('E2E Tests', 'pending'));
		expect(evaluate(head, previews).state).toBe('pending');
	});

	it('waits for Lighthouse before it reports, on a fork pull request too', () => {
		const head = greenHead();
		head.statuses = [reported('E2E Tests', 'success')];
		expect(evaluate(head, previews).description).toBe('Waiting for: Lighthouse');
	});

	it('waits for the preview statuses only when the deploy workflow posts them', () => {
		const head = greenHead();
		head.statuses = [];
		expect(evaluate(head, previews)).toEqual({
			state: 'pending',
			description: 'Waiting for: E2E Tests, Lighthouse'
		});
		expect(evaluate(head, { ...previews, previewTests: false })).toEqual({
			state: 'success',
			description: 'Every check on this commit passed'
		});
		head.statuses = [reported('E2E Tests', 'failure')];
		expect(evaluate(head, { ...previews, previewTests: false })).toEqual({
			state: 'failure',
			description: 'Failed: E2E Tests'
		});
	});

	it('waits for the CodeQL check once code scanning ran', () => {
		const head = greenHead();
		head.checkRuns = head.checkRuns.filter((check) => check.name !== 'CodeQL');
		expect(evaluate(head, previews).description).toBe('Waiting for: CodeQL');
	});

	it('ignores its own workflow and its own status', () => {
		const head = greenHead();
		const own = {
			...run('Required Checks', 'required-checks.yml', 'cancelled'),
			path: OWN_WORKFLOW
		};
		head.runs.push(own);
		head.checkRuns.push(job(own, 'Evaluate required checks', 'cancelled'));
		head.statuses.push(reported('required', 'failure'));
		expect(evaluate(head, previews).state).toBe('success');
	});

	it.each([
		['queued', null],
		['in_progress', null],
		['completed', 'failure'],
		['completed', 'cancelled']
	] as const)('leaves a %s Docker preview (%s) out of the verdict', (status, conclusion) => {
		const head = greenHead();
		const docker = run('Docker Preview', 'docker-preview.yml', conclusion, { status });
		head.runs.push(docker);
		head.checkRuns.push(job(docker, 'Docker preview / Deploy', conclusion, status));
		expect(evaluate(head, previews).state).toBe('success');

		head.runs = head.runs.map((each) =>
			each === deploy ? { ...deploy, conclusion: 'failure' } : each
		);
		expect(evaluate(head, previews)).toEqual({ state: 'failure', description: 'Failed: Deploy' });
	});

	it('keeps the description within the commit status limit', () => {
		const head = greenHead();
		for (let shard = 1; shard <= 12; shard += 1)
			head.checkRuns.push(job(staticChecks, `Unit Tests (tooling ${shard}/12)`, 'failure'));
		expect(evaluate(head, previews).description.length).toBeLessThanOrEqual(140);
	});
});

describe('required status of a restarted pull request', () => {
	const recorded = pullRequest2087 as Omit<HeadChecks, 'checkRuns'> & {
		checkRuns: Array<CheckRun & { started_at: string }>;
	};
	const sha = '4237efddd73469b807a682fb4de237bb6ce5885f';
	const secondRestart = '2026-12-28T00:19:21Z';
	const readAt = Date.parse('2026-12-28T00:19:24Z');
	const listDelay = 5_000;
	const past = (time: string | null) => time !== null && Date.parse(time) <= Date.now();

	let answers: typeof recorded;
	let posted: CommitStatus[];

	const running = { status: 'in_progress', conclusion: null };

	function answer(url: URL): unknown {
		const page = <T>(items: T[]) => {
			const start = (Number(url.searchParams.get('page')) - 1) * 100;
			return items.slice(start, start + 100);
		};
		if (url.pathname.endsWith('/actions/runs'))
			return {
				workflow_runs: page(
					answers.runs
						.filter((each) => Date.parse(each.created_at) + listDelay <= Date.now())
						.map((each) => (past(each.updated_at) ? each : { ...each, ...running }))
				)
			};
		if (url.pathname.endsWith('/check-runs'))
			return {
				check_runs: page(
					answers.checkRuns
						.filter((each) => past(each.started_at))
						.map((each) =>
							past(each.completed_at) ? each : { ...each, ...running, completed_at: null }
						)
				)
			};
		if (url.pathname.endsWith('/status'))
			return {
				statuses: page([
					...answers.statuses.filter((each) => past(each.updated_at)),
					...posted.slice(-1)
				])
			};
		throw new Error(`No recorded answer for ${url.pathname}`);
	}

	async function reportedStates(): Promise<string[]> {
		const reporting = report(sha);
		await vi.advanceTimersByTimeAsync(120_000);
		await reporting;
		return posted.map((status) => status.state);
	}

	beforeEach(() => {
		answers = structuredClone(recorded);
		// The recording is older than the Secret Scan job, which ends beside the Knip job.
		answers.checkRuns.push(
			...answers.checkRuns
				.filter((check) => check.name === 'Knip')
				.map((check) => ({ ...check, name: 'Secret Scan' }))
		);
		posted = [];
		vi.useFakeTimers({ now: readAt });
		vi.spyOn(console, 'log').mockImplementation(() => undefined);
		vi.stubEnv('GITHUB_API_URL', 'https://api.github.test');
		vi.stubEnv('GITHUB_REPOSITORY', 'owner/project');
		vi.stubEnv('GITHUB_SERVER_URL', 'https://github.test');
		vi.stubEnv('GITHUB_RUN_ID', '52193949372');
		vi.stubEnv('GH_TOKEN', 'token');
		vi.stubEnv('PREVIEW_TESTS', 'true');
		vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
			if (init.method === 'POST') {
				posted.push({
					...(JSON.parse(init.body as string) as CommitStatus),
					updated_at: new Date().toISOString()
				});
				return Response.json({}, { status: 201 });
			}
			return Response.json(answer(new URL(input)));
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it('stays pending while GitHub lists the cancelled runs without their replacements', async () => {
		const states = await reportedStates();
		expect(states).not.toHaveLength(0);
		expect(new Set(states)).toEqual(new Set(['pending']));
	});

	it('passes on the finished checks of the pull request', async () => {
		vi.setSystemTime(Date.parse('2026-12-28T00:43:35Z'));
		expect(await reportedStates()).toEqual(['success']);
	});

	it('fails once no replacement of a cancelled run appears', async () => {
		answers.runs = answers.runs.filter((each) => each.created_at < secondRestart);
		const states = await reportedStates();
		expect(states[0]).toBe('pending');
		expect(states.at(-1)).toBe('failure');
		expect(posted.at(-1)?.description).toContain('PR Title');
	});

	it('fails at once when a job failed next to the cancelled runs', async () => {
		const regressionGuard = answers.runs.find(
			(each) => each.path.endsWith('require-regression-guard.yml') && each.id === 52193952357
		)!;
		regressionGuard.conclusion = 'failure';
		for (const check of answers.checkRuns)
			if (check.check_suite?.id === regressionGuard.check_suite_id) check.conclusion = 'failure';
		const reporting = report(sha);
		await vi.advanceTimersByTimeAsync(0);
		await reporting;
		expect(posted).toMatchObject([
			{ state: 'failure', description: 'Failed: Regression Guard Verdict' }
		]);
	});
});

describe('required-checks workflow', () => {
	const directory = path.resolve(import.meta.dirname, '../.github/workflows');
	const read = (file: string) =>
		parseYaml(fs.readFileSync(path.join(directory, file), 'utf-8')) as {
			name: string;
			on: Record<
				string,
				{ workflows?: string[]; paths?: unknown; 'paths-ignore'?: unknown } | null
			>;
			jobs: Record<string, { name?: string }>;
		};
	const files = fs.readdirSync(directory).filter((file) => /\.ya?ml$/.test(file));

	it.each(ALWAYS_REPORTED_JOBS)('%s is a job of a workflow that runs for every change', (name) => {
		const producers = files
			.map(read)
			.filter((workflow) =>
				Object.entries(workflow.jobs).some(([id, job]) => (job.name ?? id) === name)
			);
		expect(producers, `no workflow reports ${name}`).not.toHaveLength(0);
		for (const workflow of producers)
			for (const trigger of Object.values(workflow.on))
				expect(trigger?.paths ?? trigger?.['paths-ignore']).toBeUndefined();
	});

	it('expects the preview statuses on the files their report step reads', () => {
		type Step = { run?: string; env?: Record<string, string>; with?: Record<string, string> };
		const steps = (file: string) =>
			Object.values(
				(
					parseYaml(fs.readFileSync(path.join(directory, file), 'utf-8')) as {
						jobs: Record<string, { steps?: Step[] }>;
					}
				).jobs
			).flatMap((job) => job.steps ?? []);
		const hashed = (expression = '') =>
			[...expression.matchAll(/hashFiles\('([^']+)'\)/g)].map((match) => match[1]);
		const reporters = files.flatMap((file) =>
			steps(file)
				.filter((step) => PREVIEW_STATUSES.some((name) => step.run?.includes(name)))
				.map((step) => ({ file: `.github/workflows/${file}`, step }))
		);
		expect(reporters.length, 'more than one step posts the preview statuses').toBeLessThanOrEqual(
			1
		);
		const [reporter] = reporters;
		if (!reporter) return;
		expect(PREVIEW_STATUSES.filter((name) => !reporter.step.run?.includes(name))).toEqual([]);
		const own = steps(path.basename(OWN_WORKFLOW));
		const expected = hashed(own.find((step) => step.env?.PREVIEW_TESTS)?.env?.PREVIEW_TESTS);
		expect(expected).toEqual([reporter.file, ...hashed(reporter.step.env?.SUITE)]);
		const checkout = own.find((step) => step.with?.['sparse-checkout'])?.with?.['sparse-checkout'];
		expect(checkout?.split('\n')).toEqual(expect.arrayContaining(expected));
	});

	it('re-evaluates when any other commit-triggered workflow completes', () => {
		const uncommitted = new Set(['workflow_dispatch', 'schedule', 'workflow_call']);
		const others = files
			.filter((file) => `.github/workflows/${file}` !== OWN_WORKFLOW)
			.map(read)
			.filter((workflow) => Object.keys(workflow.on).some((event) => !uncommitted.has(event)))
			.map((workflow) => workflow.name);
		expect(read(path.basename(OWN_WORKFLOW)).on.workflow_run?.workflows).toEqual(
			expect.arrayContaining(others)
		);
	});
});
