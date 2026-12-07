import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
	ALWAYS_REPORTED_JOBS,
	OWN_WORKFLOW,
	evaluate,
	type CheckRun,
	type CommitStatus,
	type HeadChecks,
	type WorkflowRun
} from './required-checks';

let nextId = 145400000000;

function run(
	name: string,
	file: string,
	conclusion: WorkflowRun['conclusion'],
	options: { created?: string; status?: string; suite?: number } = {}
): WorkflowRun {
	return {
		name,
		path: file.startsWith('dynamic/') ? file : `.github/workflows/${file}`,
		status: options.status ?? 'completed',
		conclusion,
		created_at: options.created ?? '2026-12-04T21:47:00Z',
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
const forkPreview = run('E2E Tests (Fork Preview)', 'e2e-fork-preview.yml', 'skipped');

function greenHead(): HeadChecks {
	return {
		runs: [staticChecks, metadata, reducedExport, codeql, forkPreview],
		checkRuns: [
			...ALWAYS_REPORTED_JOBS.map((name) =>
				job(name === 'PR Title' ? metadata : staticChecks, name, 'success')
			),
			job(reducedExport, 'Export Without Tests', 'success'),
			job(reducedExport, 'Created Project With Tests', 'success'),
			job(codeql, 'Analyze (javascript-typescript)', 'success'),
			job(forkPreview, 'Fork Preview E2E', 'skipped'),
			app('github-advanced-security', 'CodeQL', 'success'),
			app('cloudflare-workers-and-pages', 'Workers Builds: saas-starter', 'success'),
			app('macroscopeapp', 'Macroscope - Correctness Check', 'skipped')
		],
		statuses: [reported('E2E Tests', 'success'), reported('Lighthouse', 'success')],
		crossRepository: false
	};
}

describe('required verdict', () => {
	it('passes when every check passed or skipped', () => {
		expect(evaluate(greenHead()).state).toBe('success');
	});

	it('fails on the checks PR 1769 merged with', () => {
		const head = greenHead();
		const failedExport = { ...reducedExport, conclusion: 'failure' as const };
		head.runs = [staticChecks, metadata, failedExport, codeql, forkPreview];
		head.checkRuns = head.checkRuns.map((check) =>
			['Export Without Tests', 'Created Project With Tests', 'CodeQL'].includes(check.name)
				? { ...check, conclusion: 'failure' }
				: check
		);
		expect(evaluate(head)).toEqual({
			state: 'failure',
			description: 'Failed: Export Without Tests, Created Project With Tests, CodeQL'
		});
	});

	it.each(['cancelled', 'timed_out', 'action_required', 'startup_failure'] as const)(
		'fails when a workflow run ended %s',
		(conclusion) => {
			const head = greenHead();
			head.runs.push(run('Windows Process Lifecycle', 'windows-process-lifecycle.yml', conclusion));
			expect(evaluate(head)).toMatchObject({
				state: 'failure',
				description: 'Failed: Windows Process Lifecycle'
			});
		}
	);

	it('fails on a failed job even when its run concluded success', () => {
		const head = greenHead();
		head.checkRuns.push(job(staticChecks, 'Type Check', 'failure'));
		expect(evaluate(head).description).toBe('Failed: Type Check');
	});

	it.each(['failure', 'error'] as const)('fails on a %s commit status', (state) => {
		const head = greenHead();
		head.statuses = [reported('E2E Tests', 'success'), reported('Lighthouse', state)];
		expect(evaluate(head).state).toBe('failure');
	});

	it('fails on a timed out third-party check', () => {
		const head = greenHead();
		head.checkRuns.push(
			app('socket-security', 'Socket Security: Pull Request Alerts', 'timed_out')
		);
		expect(evaluate(head).state).toBe('failure');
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
		expect(evaluate(head).state).toBe('success');

		head.runs = head.runs.filter((each) => each !== newer);
		expect(evaluate(head).state).toBe('failure');
	});

	it('judges a rerun job by its newest attempt', () => {
		const head = greenHead();
		head.checkRuns.push(
			job(staticChecks, 'Unit Tests (app 4/12)', 'failure'),
			job(staticChecks, 'Unit Tests (app 4/12)', 'success')
		);
		expect(evaluate(head).state).toBe('success');
	});

	it('waits for a workflow run that has not finished', () => {
		const head = greenHead();
		head.runs.push(
			run('Reduced Export', 'reduced-export.yml', null, {
				status: 'in_progress',
				created: '2026-12-04T23:00:00Z'
			})
		);
		expect(evaluate(head)).toEqual({
			state: 'pending',
			description: 'Waiting for: Reduced Export'
		});
	});

	it('waits for a third-party check in progress', () => {
		const head = greenHead();
		head.checkRuns = head.checkRuns.map((check) =>
			check.name === 'Workers Builds: saas-starter'
				? { ...check, status: 'in_progress', conclusion: null }
				: check
		);
		expect(evaluate(head).state).toBe('pending');
	});

	it('waits for a job every pull request reports, even when its workflow was removed', () => {
		const head = greenHead();
		head.runs = head.runs.filter((each) => each !== staticChecks);
		head.checkRuns = head.checkRuns.filter(
			(check) => check.check_suite?.id !== staticChecks.check_suite_id
		);
		expect(evaluate(head)).toMatchObject({ state: 'pending' });
		expect(evaluate(head).description).toContain('Lint & Format');
	});

	it('waits for E2E Tests before it reports', () => {
		const head = greenHead();
		head.statuses = [reported('Lighthouse', 'success')];
		expect(evaluate(head).description).toBe('Waiting for: E2E Tests');
		head.statuses.push(reported('E2E Tests', 'pending'));
		expect(evaluate(head).state).toBe('pending');
	});

	it('waits for Lighthouse once a Workers build of the base repository exists', () => {
		const head = greenHead();
		head.statuses = [reported('E2E Tests', 'success')];
		expect(evaluate(head).description).toBe('Waiting for: Lighthouse');
	});

	it('expects no Lighthouse status on a fork pull request', () => {
		const head = greenHead();
		head.crossRepository = true;
		head.checkRuns = head.checkRuns.filter(
			(check) => check.app?.slug !== 'cloudflare-workers-and-pages'
		);
		head.statuses = [reported('E2E Tests', 'success')];
		expect(evaluate(head).state).toBe('success');
	});

	it('accepts the Vercel preview E2E in place of the Cloudflare one', () => {
		const head = greenHead();
		head.statuses = [reported('E2E Tests (Vercel)', 'success'), reported('Lighthouse', 'success')];
		expect(evaluate(head).state).toBe('success');
	});

	it('waits for the CodeQL check once code scanning ran', () => {
		const head = greenHead();
		head.checkRuns = head.checkRuns.filter((check) => check.name !== 'CodeQL');
		expect(evaluate(head).description).toBe('Waiting for: CodeQL');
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
		expect(evaluate(head).state).toBe('success');
	});

	it('passes when the preview E2E run of the head cancels the supersede run', () => {
		const head = greenHead();
		const supersede = run('Supersede Preview E2E', 'supersede-preview-e2e.yml', 'cancelled');
		head.runs.push(supersede);
		head.checkRuns.push(job(supersede, 'Cancel older preview E2E', 'cancelled'));
		expect(evaluate(head).state).toBe('success');
	});

	it('keeps the description within the commit status limit', () => {
		const head = greenHead();
		for (let shard = 1; shard <= 12; shard += 1)
			head.checkRuns.push(job(staticChecks, `Unit Tests (tooling ${shard}/12)`, 'failure'));
		expect(evaluate(head).description.length).toBeLessThanOrEqual(140);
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

	it('re-evaluates when any other commit-triggered workflow completes', () => {
		const uncommitted = new Set(['workflow_dispatch', 'schedule']);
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
