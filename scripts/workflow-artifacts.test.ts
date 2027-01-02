import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { sanitizedGitEnv } from '../packages/tooling/src/git-context';
import { sharedTestSettings, toolingTestSettings } from '../packages/tooling/src/vitest-settings';
import {
	evaluate,
	interpolate,
	isTruthy,
	runsWhen,
	toText,
	type ExpressionContexts,
	type ExpressionValue
} from './github-expression';
import { startsTests, testRun } from './workflow-commands';

/**
 * Actions artifacts and caches share one account-wide storage quota. When it
 * fills up, every upload across every repository fails — including uploads a
 * deployment depends on. Diagnostic uploads without retention-days use the
 * repository default of 90 days, accumulating reports beyond their useful life.
 *
 * This guard enforces bounded artifact retention for every workflow and local
 * composite action:
 * - every upload-artifact step declares retention-days;
 * - no retention exceeds MAX_RETENTION_DAYS;
 * - diagnostic artifacts expire within DIAGNOSTIC_RETENTION_DAYS, including
 *   passing Playwright runs whose retry traces and timings remain useful.
 *
 * Forks extend DIAGNOSTIC_ARTIFACT_PREFIXES with the name prefixes of their own
 * diagnostic artifacts and list deployment-critical artifacts (e.g. release
 * manifests) in LONG_LIVED_ARTIFACT_PREFIXES so they may keep MAX_RETENTION_DAYS.
 * A release job publishes a RELEASE_WITNESS_ARTIFACTS file unchanged, and its
 * digest proves the published body for WITNESS_RETENTION_DAYS.
 */

// Short-lived reports, including retries hidden by an overall successful run.
const DIAGNOSTIC_ARTIFACT_PREFIXES = ['e2e-', 'lighthouse-'];

// Name prefixes of artifacts a machine consumer reads later (deploy manifests,
// audit evidence). They may upload unconditionally and keep the maximum.
const LONG_LIVED_ARTIFACT_PREFIXES = ['create-saas-starter-', 'eslint-plugin-saas-starter-'];

const RELEASE_WITNESS_ARTIFACTS = ['release-notes'];

const DIAGNOSTIC_RETENTION_DAYS = 7;
const MAX_RETENTION_DAYS = 30;
const WITNESS_RETENTION_DAYS = 90;

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WORKFLOWS_DIR = path.join(REPO_ROOT, '.github/workflows');
const ACTIONS_DIR = path.join(REPO_ROOT, '.github/actions');

interface UploadStep {
	file: string;
	stepName: string;
	artifactName: string | null;
	retentionDays: number | null;
}

interface StepDocument {
	inputs?: Record<string, { default?: string }>;
	jobs?: Record<string, WorkflowJob>;
	runs?: { steps?: WorkflowStep[] };
}

function withGrouped(steps: WorkflowStep[] = []): WorkflowStep[] {
	return steps.flatMap((step) => [step, ...withGrouped(step.parallel)]);
}

function uploadSteps(file: string, source: string): UploadStep[] {
	const document = parseYaml(source) as StepDocument;
	return [
		...Object.values(document.jobs ?? {}).flatMap((job) => withGrouped(job.steps)),
		...withGrouped(document.runs?.steps)
	]
		.filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
		.map((step) => ({
			file,
			stepName: step.name ?? '(unnamed)',
			artifactName:
				step.with?.name?.replace(
					/\$\{\{\s*inputs\.([\w-]+)\s*\}\}/g,
					(expression, input: string) => document.inputs?.[input]?.default ?? expression
				) ?? null,
			retentionDays: step.with?.['retention-days'] ?? null
		}));
}

const named = (prefixes: readonly string[], artifactName: string) =>
	prefixes.some((prefix) => artifactName.startsWith(prefix));

const maximumRetention = (artifactName: string) =>
	RELEASE_WITNESS_ARTIFACTS.includes(artifactName) ? WITNESS_RETENTION_DAYS : MAX_RETENTION_DAYS;

const workflows = fs
	.readdirSync(WORKFLOWS_DIR)
	.filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'));

const actions = fs
	.readdirSync(ACTIONS_DIR, { recursive: true, encoding: 'utf-8' })
	.filter((file) => /(?:^|[\\/])action\.ya?ml$/.test(file))
	.map((file) => path.join(ACTIONS_DIR, file));

const uploads = [...workflows.map((file) => path.join(WORKFLOWS_DIR, file)), ...actions].flatMap(
	(file) => uploadSteps(path.relative(REPO_ROOT, file), fs.readFileSync(file, 'utf-8'))
);

describe('workflow artifact retention', () => {
	it('reads an upload step in each form a step can start with', () => {
		const workflow = [
			'jobs:',
			'  report:',
			'    steps:',
			'      - uses: actions/checkout@v6',
			'      - uses: actions/upload-artifact@v7',
			'        with:',
			'          name: bare',
			'          retention-days: 1',
			'      - name: Upload named',
			'        uses: actions/upload-artifact@v7',
			'        with:',
			'          name: named',
			'          retention-days: 2',
			'      - if: always()',
			'        uses: actions/upload-artifact@v7',
			'        with:',
			'          name: conditional',
			'      - parallel:',
			'          - run: bun run build',
			'          - name: Upload grouped',
			'            uses: actions/upload-artifact@v7',
			'            with:',
			'              name: grouped',
			'              retention-days: 4'
		].join('\n');
		const action = [
			'inputs:',
			'  evidence:',
			'    default: composite',
			'runs:',
			'  using: composite',
			'  steps:',
			'    - uses: actions/upload-artifact@v7',
			'      with:',
			'        name: ${{ inputs.evidence }}',
			'        retention-days: 3'
		].join('\n');

		expect([
			...uploadSteps('workflow.yml', workflow),
			...uploadSteps('action.yml', action)
		]).toEqual([
			{ file: 'workflow.yml', stepName: '(unnamed)', artifactName: 'bare', retentionDays: 1 },
			{ file: 'workflow.yml', stepName: 'Upload named', artifactName: 'named', retentionDays: 2 },
			{
				file: 'workflow.yml',
				stepName: '(unnamed)',
				artifactName: 'conditional',
				retentionDays: null
			},
			{
				file: 'workflow.yml',
				stepName: 'Upload grouped',
				artifactName: 'grouped',
				retentionDays: 4
			},
			{ file: 'action.yml', stepName: '(unnamed)', artifactName: 'composite', retentionDays: 3 }
		]);
	});

	it('finds the known upload sites (parser sanity check)', () => {
		expect(uploads.map((upload) => upload.file)).toContain(
			path.join('.github', 'actions', 'e2e-run', 'action.yml')
		);
		for (const upload of uploads) {
			expect(upload.artifactName, `${upload.file}: ${upload.stepName}`).not.toBeNull();
		}
	});

	it('bounds every artifact upload to the maximum retention', () => {
		for (const upload of uploads) {
			const label = `${upload.file}: ${upload.stepName}`;
			expect(upload.retentionDays, `${label} must declare retention-days`).not.toBeNull();
			expect(upload.retentionDays!, label).toBeLessThanOrEqual(
				maximumRetention(upload.artifactName!)
			);
		}
	});

	it('keeps diagnostic artifacts on short retention', () => {
		for (const upload of uploads) {
			if (!named(DIAGNOSTIC_ARTIFACT_PREFIXES, upload.artifactName!)) continue;
			const label = `${upload.file}: ${upload.stepName}`;
			expect(upload.retentionDays!, label).toBeLessThanOrEqual(DIAGNOSTIC_RETENTION_DAYS);
		}
	});

	it('classifies every artifact name (no unreviewed upload sites)', () => {
		for (const upload of uploads) {
			const label = `${upload.file}: ${upload.stepName} (${upload.artifactName})`;
			const known =
				named(DIAGNOSTIC_ARTIFACT_PREFIXES, upload.artifactName!) ||
				named(LONG_LIVED_ARTIFACT_PREFIXES, upload.artifactName!) ||
				RELEASE_WITNESS_ARTIFACTS.includes(upload.artifactName!);
			expect(
				known,
				`${label}: add its name prefix to DIAGNOSTIC_ARTIFACT_PREFIXES or LONG_LIVED_ARTIFACT_PREFIXES, or its name to RELEASE_WITNESS_ARTIFACTS`
			).toBe(true);
		}
	});
});

describe('docker build records', () => {
	it('disables build-record artifacts wherever build-push-action is used', () => {
		for (const workflow of workflows) {
			const source = fs.readFileSync(path.join(WORKFLOWS_DIR, workflow), 'utf-8');
			if (!source.includes('docker/build-push-action')) continue;
			// Build records create two retained artifacts per build; digests and
			// registry tags are the authoritative build evidence.
			expect(source, workflow).toContain('DOCKER_BUILD_RECORD_UPLOAD: false');
		}
	});
});

interface WorkflowConcurrency {
	group: string;
	'cancel-in-progress'?: unknown;
	queue?: string;
}

interface WorkflowStep {
	name?: string;
	if?: unknown;
	uses?: string;
	run?: string;
	with?: { name?: string; 'retention-days'?: number };
	'continue-on-error'?: unknown;
	parallel?: WorkflowStep[];
}

interface WorkflowJob {
	name?: string;
	uses?: string;
	needs?: string | string[];
	if?: unknown;
	'continue-on-error'?: unknown;
	steps?: WorkflowStep[];
	'timeout-minutes'?: unknown;
	'runs-on'?: unknown;
	concurrency?: WorkflowConcurrency | string;
}

interface WorkflowTrigger {
	paths?: unknown;
	'paths-ignore'?: unknown;
	types?: string[];
}

interface WorkflowFile {
	name?: string;
	on: string | string[] | Record<string, WorkflowTrigger | null>;
	concurrency?: WorkflowConcurrency | string;
	jobs: Record<string, WorkflowJob>;
}

const parsedWorkflows = new Map(
	workflows.map((file) => [
		file,
		parseYaml(fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf-8')) as WorkflowFile
	])
);

function parsedWorkflow(file: string): WorkflowFile {
	const workflow = parsedWorkflows.get(file);
	if (!workflow) throw new Error(`${file} is not a workflow in ${WORKFLOWS_DIR}`);
	return workflow;
}

function triggers(workflow: WorkflowFile): Record<string, WorkflowTrigger> {
	const on = workflow.on;
	const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
	return Object.fromEntries(
		events.map((event) => [
			event,
			(typeof on === 'object' && !Array.isArray(on) && on[event]) || {}
		])
	);
}

describe('workflow job timeouts', () => {
	// A job without timeout-minutes holds its runner for GitHub's six-hour default
	// when a step hangs. A job that only calls a reusable workflow cannot set one;
	// the callee's own jobs are checked as workflows of their own.
	it('bounds every executable job with timeout-minutes', () => {
		for (const [file, workflow] of parsedWorkflows) {
			for (const [id, job] of Object.entries(workflow.jobs)) {
				if (job.uses) continue;
				const timeout = job['timeout-minutes'];
				expect(
					typeof timeout === 'number' && timeout > 0,
					`${file}: job ${id} must declare timeout-minutes, sized at two to three times its observed p90`
				).toBe(true);
			}
		}
	});
});

describe('test name filters', () => {
	const filtered = [...parsedWorkflows].flatMap(([file, { jobs }]) =>
		Object.values(jobs).flatMap((job) =>
			(job.steps ?? [])
				.flatMap((step) => step.run?.split('\n') ?? [])
				.filter((line) => startsTests(line.trim()) && / (?:-t|--testNamePattern)\b/.test(line))
				.map((line) => ({ file, command: line.trim() }))
		)
	);

	it('name a test of each file they run, because Vitest passes when a name matches none', () => {
		for (const { file, command } of filtered) {
			const run = testRun(command);
			expect(run?.name, `${file}: end ${command} with -t '<title>'`).toBeTruthy();
			for (const test of run?.files ?? []) {
				const source = fs.readFileSync(path.join(REPO_ROOT, run?.workspace ?? '', test), 'utf-8');
				const titles = [...source.matchAll(/\b(?:describe|it|test)(?:\.\w+)?\(\s*'([^']+)'/g)];
				expect(
					titles.map((match) => match[1]),
					`${file}: ${test} has no test with this title`
				).toContain(run?.name);
			}
		}
	});
});

describe('control runner selection', () => {
	// Short control jobs run where CI_CONTROL_RUNNER points, so a fork with its own
	// runners keeps them off the queue of its long jobs; unset, they stay hosted.
	const controlJobs = [
		['check-pr-title.yml', 'check'],
		['require-english-pr.yml', 'english-metadata'],
		['require-regression-guard.yml', 'check'],
		['check-attribution.yml', 'check-bot-coauthors'],
		['unit-tests.yml', 'unit-tests'],
		['windows-process-lifecycle.yml', 'runner'],
		['required-checks.yml', 'evaluate']
	] as const;

	const runnerFor = (file: string, job: string, controlRunner: string) =>
		interpolate(parsedWorkflow(file).jobs[job]?.['runs-on'], {
			vars: { CI_CONTROL_RUNNER: controlRunner }
		});

	it.each(controlJobs)('%s %s stays on ubuntu-latest while unset', (file, job) => {
		expect(runnerFor(file, job, '')).toBe('ubuntu-latest');
	});

	it.each(controlJobs)('%s %s runs on the configured control runner', (file, job) => {
		expect(runnerFor(file, job, 'fork-control')).toBe('fork-control');
	});
});

describe('GitHub expression evaluation', () => {
	const contexts = {
		github: { run_attempt: '1', event: { pull_request: { number: 7 } }, ref: 'refs/heads/main' }
	};

	it.each([
		['github.run_attempt == 1', true],
		["github.ref == 'REFS/HEADS/MAIN'", true],
		['github.event.missing == null', true],
		['github.event.pull_request.number || github.run_id', 7],
		["github.event.missing && 'x' || 'fallback'", 'fallback'],
		["!(github.run_attempt != '1')", true],
		["contains('Preview Alias URL', 'alias')", true],
		["format('{0}-{{x}}', github.event.pull_request.number)", '7-{x}']
	])('evaluates %s like the runner', (expression, expected) => {
		expect(evaluate(expression, contexts)).toEqual(expected);
	});

	it.each([
		"startsWith(github.ref, 'refs/')",
		'github.run_attempt > 1',
		'github.event.*.number',
		'vars.E2E_RUNNER',
		'always()'
	])('refuses the unmodelled expression %s', (expression) => {
		expect(() => evaluate(expression, contexts)).toThrow();
	});

	const afterFailure = { success: false, failure: true, cancelled: false };

	it.each([
		[undefined, false],
		[true, false],
		['always()', true],
		['${{ !cancelled() }}', true],
		['failure() && github.run_attempt == 1', true],
		["'always()' && github.run_attempt == 1", false],
		["contains('always()', 'always')", false]
	])('runs the condition %j after a failure like the runner: %j', (condition, expected) => {
		expect(runsWhen(condition, contexts, afterFailure)).toBe(expected);
	});
});

/**
 * Supersede policy for validation runs a pull request triggers.
 *
 * A newer first-attempt run for the same pull request or preview identity
 * cancels the older one, so stale work stops holding runners. A rerun gets a
 * group of its own: rerunning an older run must not cancel the current head's
 * checks, and a newer push must not cancel a rerun someone asked for. Where the
 * event names the pull request's current head (check_run), a build that
 * completes after a newer push must not cancel the newer head's run either.
 *
 * Groups are evaluated from event fixtures shaped like real payloads, so the
 * policy follows what GitHub computes rather than how the expression reads.
 */

const REPOSITORY = 'stickerdaniel/saas-starter';
const MAIN_SHA = '7ff20deb5c83d5300191b2d8bc97e9d91b456f8e';
const OLDER_HEAD = 'd7fa9318054279ab4a03811807c0fc4f4fc50209';
const NEWER_HEAD = '53788f8c9bb606f1f97426c404d13a8d229b718f';

interface RunFixture {
	pr: number;
	head: string;
	runId: string;
	attempt?: number;
	// A fork pull request's head repository; the base repository otherwise.
	headRepo?: string;
}

function githubContexts(
	workflow: string,
	eventName: string,
	event: ExpressionValue,
	ref: string,
	run: RunFixture
): ExpressionContexts {
	return {
		github: {
			workflow,
			event_name: eventName,
			event,
			ref,
			repository: REPOSITORY,
			run_id: run.runId,
			// The runner exposes both as strings.
			run_attempt: String(run.attempt ?? 1)
		},
		inputs: {},
		vars: {}
	};
}

function branchOf(pr: number): string {
	return pr === 1276 ? 'renovate/npm-better-auth-vulnerability' : `fix/pr-${pr}`;
}

// Shape of `gh api repos/stickerdaniel/saas-starter/pulls/1276` (the webhook's
// pull_request object), trimmed to the fields workflows read. pull_request_target
// carries the same payload but runs on the base branch.
function pullRequestEvent(
	workflow: string,
	run: RunFixture,
	eventName: 'pull_request' | 'pull_request_target' = 'pull_request'
): ExpressionContexts {
	const repo = { full_name: REPOSITORY };
	const event = {
		action: 'synchronize',
		number: run.pr,
		pull_request: {
			number: run.pr,
			state: 'open',
			head: {
				ref: branchOf(run.pr),
				sha: run.head,
				repo: { full_name: run.headRepo ?? REPOSITORY }
			},
			base: { ref: 'main', sha: MAIN_SHA, repo },
			user: { login: 'renovate[bot]' }
		}
	};
	const ref = eventName === 'pull_request' ? `refs/pull/${run.pr}/merge` : 'refs/heads/main';
	return githubContexts(workflow, eventName, event, ref, run);
}

// Shape of the Cloudflare check run 122484880911 on PR 1276 (`gh api
// repos/stickerdaniel/saas-starter/commits/<sha>/check-runs`). The webhook embeds
// the full check suite, whose head_branch comes from `gh api .../check-suites/<id>`.
// pull_requests[].head.sha is the pull request's head when the event fires, which
// is how a late build of an older commit tells itself apart.
function checkRunEvent(
	workflow: string,
	run: RunFixture & { build?: string; associated?: boolean; conclusion?: string }
): ExpressionContexts {
	const repo = {
		id: 1040341837,
		name: 'saas-starter',
		url: `https://api.github.com/repos/${REPOSITORY}`
	};
	const build = run.build ?? run.head;
	const event = {
		action: 'completed',
		check_run: {
			id: 122484880911,
			name: 'Workers Builds: saas-starter',
			head_sha: build,
			status: 'completed',
			conclusion: run.conclusion ?? 'success',
			app: { id: 85455, slug: 'cloudflare-workers-and-pages' },
			check_suite: { id: 110015208275, head_branch: branchOf(run.pr), head_sha: build },
			output: {
				title: 'Workers Builds: saas-starter',
				summary: 'Preview Alias URL: https://example'
			},
			pull_requests:
				run.associated === false
					? []
					: [
							{
								id: 5039515423,
								number: run.pr,
								url: `https://api.github.com/repos/${REPOSITORY}/pulls/${run.pr}`,
								head: { ref: branchOf(run.pr), sha: run.head, repo },
								base: { ref: 'main', sha: MAIN_SHA, repo }
							}
						]
		}
	};
	// check_run workflows run on the default branch.
	return githubContexts(workflow, 'check_run', event, 'refs/heads/main', run);
}

interface SupersedeCase {
	older: ExpressionContexts;
	newer: ExpressionContexts;
	otherPr: ExpressionContexts;
	rerun: ExpressionContexts;
	// Runs for the same pull request that must not cancel the newer head's run.
	stale: Array<[string, ExpressionContexts]>;
}

function pullRequestCases(workflow: string): SupersedeCase {
	return {
		older: pullRequestEvent(workflow, { pr: 1276, head: OLDER_HEAD, runId: '40809070601' }),
		newer: pullRequestEvent(workflow, { pr: 1276, head: NEWER_HEAD, runId: '40809070663' }),
		otherPr: pullRequestEvent(workflow, { pr: 1280, head: NEWER_HEAD, runId: '40809070700' }),
		rerun: pullRequestEvent(workflow, {
			pr: 1276,
			head: OLDER_HEAD,
			runId: '40809070601',
			attempt: 2
		}),
		stale: []
	};
}

const SUPERSEDE_CASES: Record<string, (workflow: string) => SupersedeCase> = {
	pull_request: pullRequestCases,
	// A callee inherits its caller's event and payload; github.workflow names the caller.
	workflow_call: (workflow) => pullRequestCases(`${workflow} caller`),
	check_run: (workflow) => ({
		older: checkRunEvent(workflow, { pr: 1276, head: OLDER_HEAD, runId: '40809222801' }),
		newer: checkRunEvent(workflow, { pr: 1276, head: NEWER_HEAD, runId: '40809222845' }),
		otherPr: checkRunEvent(workflow, { pr: 1280, head: NEWER_HEAD, runId: '40809222900' }),
		rerun: checkRunEvent(workflow, {
			pr: 1276,
			head: OLDER_HEAD,
			runId: '40809222801',
			attempt: 2
		}),
		stale: [
			[
				'a build of the older commit completing after the newer push',
				checkRunEvent(workflow, {
					pr: 1276,
					head: NEWER_HEAD,
					build: OLDER_HEAD,
					runId: '40809222950'
				})
			],
			[
				'a build without pull request association',
				checkRunEvent(workflow, {
					pr: 1276,
					head: NEWER_HEAD,
					associated: false,
					runId: '40809222990'
				})
			]
		]
	})
};

// Validation events a pull request causes.
const PR_VALIDATION_EVENTS = new Set(Object.keys(SUPERSEDE_CASES));

const callersOf = (file: string) =>
	[...parsedWorkflows].filter(([, { jobs }]) =>
		Object.values(jobs).some(({ uses }) => uses === `./.github/workflows/${file}`)
	);

const startsForPullRequest = ([file, workflow]: readonly [string, WorkflowFile]): boolean =>
	Object.keys(triggers(workflow)).some((event) =>
		event === 'workflow_call'
			? callersOf(file).some(startsForPullRequest)
			: event === 'pull_request_target' || PR_VALIDATION_EVENTS.has(event)
	);

/**
 * A called workflow is part of its caller's run, and the caller is checked for its own events.
 * Only a workflow group of the callee can cancel a run its caller keeps.
 */
const needsSupersession = (file: string, workflow: WorkflowFile, event: string): boolean =>
	PR_VALIDATION_EVENTS.has(event) &&
	(event !== 'workflow_call' ||
		(workflow.concurrency !== undefined && callersOf(file).some(startsForPullRequest)));

function resolveConcurrency(
	concurrency: WorkflowConcurrency | string | undefined,
	contexts: ExpressionContexts
): { group: string; cancel: boolean; queue: string | undefined } | undefined {
	if (concurrency === undefined) return undefined;
	const declared = typeof concurrency === 'string' ? { group: concurrency } : concurrency;
	return {
		group: toText(interpolate(declared.group, contexts)),
		cancel: isTruthy(interpolate(declared['cancel-in-progress'] ?? false, contexts)),
		queue: declared.queue
	};
}

function expectQueuedPerKey(
	concurrency: WorkflowConcurrency | string | undefined,
	first: ExpressionContexts,
	second: ExpressionContexts,
	other: ExpressionContexts
): void {
	const [a, b, c] = [first, second, other].map((contexts) =>
		resolveConcurrency(concurrency, contexts)
	);
	expect(a, 'declares concurrency').toBeDefined();
	expect(b!.group, 'the same identity shares one group').toBe(a!.group);
	expect(b!.cancel, 'a later run queues instead of cancelling').toBe(false);
	expect(b!.queue, 'every queued run waits its turn').toBe('max');
	expect(c!.group, 'another identity runs independently').not.toBe(a!.group);
}

// Workflows that queue, or stay ungrouped, instead of superseding. Each
// entry asserts the behaviour it keeps, so an exemption cannot hide a gap.
const SUPERSEDE_EXEMPTIONS: Record<string, (workflow: WorkflowFile) => void> = {
	// Each pull request event deploys a stage and then tests it, so a newer push queues
	// behind the stage's running deploy instead of cancelling it midway. Only the admitted
	// job holds the stage group, so the workflow itself declares none.
	'deploy.yml': (workflow) => {
		expect(workflow.concurrency, 'no workflow group may cancel a stage writer').toBeUndefined();
		const event = (pr: number, head: string, runId: string) =>
			pullRequestEvent(workflow.name!, { pr, head, runId });
		expectQueuedPerKey(
			workflow.jobs['pull-request']?.concurrency,
			event(1276, OLDER_HEAD, '1'),
			event(1276, NEWER_HEAD, '2'),
			event(1280, NEWER_HEAD, '3')
		);
	},
	// A called workflow runs under the group of the job that calls it.
	'deploy-stage.yml': (workflow) => {
		expect(workflow.concurrency).toBeUndefined();
		for (const [id, job] of Object.entries(workflow.jobs))
			expect(job.concurrency, `job ${id} runs under its caller's group`).toBeUndefined();
	},
	'docker-preview.yml': (workflow) => {
		expect(workflow.concurrency, 'no workflow group may cancel a stage writer').toBeUndefined();
		const [first, other] = [1276, 1280].map((pr) =>
			resolveConcurrency(
				workflow.jobs.deploy?.concurrency,
				pullRequestEvent(workflow.name!, { pr, head: NEWER_HEAD, runId: String(pr) })
			)
		);
		expect(first, 'pull requests claim an address of the one host in turn').toEqual(other);
		expect(first).toMatchObject({ cancel: false, queue: 'max' });
	},
	// The verdict reads the PR body of its triggering event, and `edited` and
	// `synchronize` runs can enter concurrency out of order. Any group would let a
	// stale run cancel the newer head's run (without a queue, even a pending one),
	// leaving the head without its required verdict. The job takes seconds, so
	// superseding saves nothing.
	'require-regression-guard.yml': (workflow) => {
		expect(workflow.concurrency, 'no group may cancel the newer head verdict').toBeUndefined();
		for (const [id, job] of Object.entries(workflow.jobs)) {
			expect(job.concurrency, `job ${id} may not cancel the newer head verdict`).toBeUndefined();
		}
	},
	'required-checks.yml': (workflow) => {
		const sweep = (head: string, runId: string, producer: number): ExpressionContexts => {
			const contexts = checkRunEvent(workflow.name!, { pr: 1276, head, runId });
			const github = contexts.github as Record<string, ExpressionValue>;
			return {
				...contexts,
				github: {
					...github,
					event_name: 'workflow_run',
					event: {
						action: 'completed',
						workflow_run: { id: producer, run_attempt: 1, head_sha: head, event: 'check_run' }
					}
				}
			};
		};
		const [first, second, other, swept, sweptOther] = [
			checkRunEvent(workflow.name!, { pr: 1276, head: NEWER_HEAD, runId: '1' }),
			checkRunEvent(workflow.name!, { pr: 1276, head: NEWER_HEAD, runId: '2', attempt: 2 }),
			checkRunEvent(workflow.name!, { pr: 1280, head: OLDER_HEAD, runId: '3' }),
			sweep(NEWER_HEAD, '4', 47437829099),
			sweep(NEWER_HEAD, '5', 47435923726)
		].map((contexts) => resolveConcurrency(workflow.jobs.evaluate?.concurrency, contexts));
		expect(
			workflow.concurrency,
			'a skipped run must not replace a pending evaluation'
		).toBeUndefined();
		expect(second!.group, 'runs for one commit share a group').toBe(first!.group);
		expect(second!.cancel, 'an evaluation is never cancelled midway').toBe(false);
		expect(second!.queue, 'a newer run replaces the pending one').toBeUndefined();
		expect(other!.group, 'another commit runs independently').not.toBe(first!.group);
		expect(swept!.group, 'a sweep never replaces an evaluation').not.toBe(first!.group);
		expect(
			sweptOther!.group,
			'sweeps for different preview runs never replace each other'
		).not.toBe(swept!.group);
	}
};

describe('pull request run supersession', () => {
	const inScope = [...parsedWorkflows].filter(([file, workflow]) =>
		Object.keys(triggers(workflow)).some((event) => needsSupersession(file, workflow, event))
	);

	it('finds the pull request validation workflows (parser sanity check)', () => {
		expect(inScope.map(([file]) => file)).toContain('static-checks.yml');
		expect(inScope.map(([file]) => file)).toContain('deploy.yml');
	});

	it.each(Object.keys(SUPERSEDE_EXEMPTIONS))('keeps the exempt behaviour of %s', (file) => {
		SUPERSEDE_EXEMPTIONS[file]!(parsedWorkflow(file));
	});

	const checked = inScope.flatMap(([file, workflow]) =>
		Object.keys(triggers(workflow))
			.filter(
				(event) => needsSupersession(file, workflow, event) && !(file in SUPERSEDE_EXEMPTIONS)
			)
			.map((event) => [file, event] as const)
	);

	it.each(checked)('%s supersedes older %s runs and isolates reruns', (file, event) => {
		const workflow = parsedWorkflow(file);
		const cases = SUPERSEDE_CASES[event];
		expect(
			cases,
			`${file}: ${event} carries no pull request identity; add it to SUPERSEDE_EXEMPTIONS with the serialization it keeps`
		).toBeDefined();
		const scenario = cases!(workflow.name ?? file);
		const resolve = (contexts: ExpressionContexts) =>
			resolveConcurrency(workflow.concurrency, contexts);
		const newer = resolve(scenario.newer);
		expect(
			newer,
			`${file}: declare a workflow concurrency group keyed by the pull request, with github.run_attempt == 1 && <pr> || github.run_id`
		).toBeDefined();
		expect(resolve(scenario.older)!.group, 'a newer run joins the older run of its PR').toBe(
			newer!.group
		);
		expect(newer!.cancel, 'a newer run cancels the older run of its PR').toBe(true);
		expect(resolve(scenario.otherPr)!.group, 'another PR keeps its own group').not.toBe(
			newer!.group
		);
		const rerun = resolve(scenario.rerun)!.group;
		expect(
			[resolve(scenario.older)!.group, newer!.group],
			'a rerun gets its own group (github.run_attempt == 1 && <pr> || github.run_id)'
		).not.toContain(rerun);
		for (const [label, contexts] of scenario.stale) {
			expect(resolve(contexts)!.group, `${label} must not cancel the newer head`).not.toBe(
				newer!.group
			);
		}
	});
});

const REQUIRED_STATUS = { context: 'required', workflow: 'required-checks.yml', job: 'evaluate' };

describe('required status producer', () => {
	it(`${REQUIRED_STATUS.workflow} keeps the job ${REQUIRED_STATUS.job}`, () => {
		expect(parsedWorkflow(REQUIRED_STATUS.workflow).jobs[REQUIRED_STATUS.job]).toBeDefined();
	});

	it(`${REQUIRED_STATUS.workflow} runs for every change`, () => {
		for (const [event, filter] of Object.entries(
			triggers(parsedWorkflow(REQUIRED_STATUS.workflow))
		)) {
			expect(
				filter.paths ?? filter['paths-ignore'],
				`on.${event} must not filter paths: a workflow GitHub never starts leaves the required status pending`
			).toBeUndefined();
		}
	});
});

const SETTINGS = { sharedTestSettings, toolingTestSettings };
type WithoutSelectors<T> = {
	[K in keyof T]: [Extract<keyof T[K], 'test' | 'projects'>] extends [never] ? T[K] : never;
};
const SETTINGS_NAMES = new Map(
	Object.entries(SETTINGS satisfies WithoutSelectors<typeof SETTINGS>).map(
		([identifier, settings]) => [identifier, 'name' in settings ? settings.name : undefined]
	)
);
const SETTINGS_FILE = createRequire(import.meta.url).resolve(
	'../packages/tooling/src/vitest-settings.ts'
);
const CONFIG_FUNCTIONS = new Set(['defineConfig', 'mergeConfig']);

/**
 * The names in `source` that are the config functions of `vitest/config` or the shared settings:
 * a value import of that name, without an alias, from that module, and no other declaration of
 * the name anywhere in the file.
 */
function provenImports(source: ts.SourceFile): Set<string> {
	const { resolve } = createRequire(source.fileName);
	const isSettings = (module: string) => {
		try {
			return resolve(module) === SETTINGS_FILE;
		} catch {
			return false;
		}
	};
	const proven = new Map<string, ts.Identifier>();
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
			continue;
		}
		if (statement.importClause?.isTypeOnly) continue;
		const bindings = statement.importClause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		const module = statement.moduleSpecifier.text;
		const names =
			module === 'vitest/config'
				? CONFIG_FUNCTIONS
				: isSettings(module)
					? SETTINGS_NAMES
					: undefined;
		for (const { name, propertyName, isTypeOnly } of bindings.elements) {
			if (names?.has(name.text) && !propertyName && !isTypeOnly) proven.set(name.text, name);
		}
	}
	const visit = (node: ts.Node): void => {
		if (
			ts.isIdentifier(node) &&
			'name' in node.parent &&
			node.parent.name === node &&
			proven.get(node.text) !== node
		) {
			proven.delete(node.text);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return new Set(proven.keys());
}

/**
 * The names of the Vitest projects in `configPath`, read as Vitest applies the config: the `test`
 * option of the object that the default export hands to `defineConfig`, directly or as the one
 * return value of an arrow function, then the entries of its `projects` array or its own name. The
 * last write of a key counts, as in JavaScript. A write the reader cannot follow is an error unless
 * a later property assignment replaces it: a computed key, a spread of anything but the shared
 * settings, a shorthand, a method and an accessor. So a project written in another form fails the
 * matrix check instead of escaping it. `defineConfig`, `mergeConfig` and the shared settings count
 * only as proven imports. The type `WithoutSelectors` allows no `test` and no `projects` key in the
 * shared settings, and both objects are frozen, so a spread of them writes neither.
 */
function vitestProjects(configPath: string): string[] {
	const source = ts.createSourceFile(
		configPath,
		fs.readFileSync(configPath, 'utf-8'),
		ts.ScriptTarget.Latest,
		true
	);
	const proven = provenImports(source);
	const calls = (node: ts.Expression, name: string): node is ts.CallExpression =>
		ts.isCallExpression(node) &&
		ts.isIdentifier(node.expression) &&
		node.expression.text === name &&
		proven.has(name);
	type Write = ts.Expression | { unreadable: ts.Node } | undefined;
	const unreadable = (node: ts.Node) =>
		new Error(`cannot read the name of the Vitest project ${node.getText()}`);
	const keyOf = (name: ts.PropertyName) =>
		ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
	const lastWrite = (node: ts.Expression, key: string): Write => {
		if (ts.isIdentifier(node) && proven.has(node.text)) {
			const name = SETTINGS_NAMES.get(node.text);
			return key === 'name' && name !== undefined
				? ts.factory.createStringLiteral(name)
				: undefined;
		}
		if (ts.isObjectLiteralExpression(node)) {
			return node.properties.reduce<Write>((last, entry) => {
				if (ts.isSpreadAssignment(entry)) return lastWrite(entry.expression, key) ?? last;
				const name = keyOf(entry.name);
				if (name === undefined) return { unreadable: entry };
				if (name !== key) return last;
				return ts.isPropertyAssignment(entry) ? entry.initializer : { unreadable: entry };
			}, undefined);
		}
		if (calls(node, 'mergeConfig') && node.arguments.length === 2) {
			const writes = node.arguments
				.map((argument) => lastWrite(argument, key))
				.filter((write) => write !== undefined);
			return writes.length > 1 && key !== 'name' ? { unreadable: node } : writes.at(-1);
		}
		return { unreadable: node };
	};
	const read = (node: ts.Expression, key: string) => {
		const write = lastWrite(node, key);
		if (write && 'unreadable' in write) throw unreadable(write.unreadable);
		return write;
	};
	const nameOf = (test: ts.Expression): string => {
		const name = read(test, 'name');
		if (name && ts.isStringLiteralLike(name)) return name.text;
		throw unreadable(name ?? test);
	};
	const configOf = (node: ts.Expression): ts.Expression => {
		if (calls(node, 'defineConfig') && node.arguments.length === 1) {
			return configOf(node.arguments[0]!);
		}
		if (!ts.isArrowFunction(node) || !ts.isBlock(node.body)) return node;
		const returns: ts.ReturnStatement[] = [];
		const collect = (child: ts.Node): void => {
			if (ts.isFunctionLike(child)) return;
			if (ts.isReturnStatement(child)) returns.push(child);
			ts.forEachChild(child, collect);
		};
		ts.forEachChild(node.body, collect);
		const [only, ...others] = returns;
		if (!only?.expression || others.length > 0) {
			throw new Error(`expected one return value of the config function in ${configPath}`);
		}
		return only.expression;
	};
	const exported = source.statements.find(ts.isExportAssignment);
	if (!exported) throw new Error(`expected a default export in ${configPath}`);
	const test = read(configOf(exported.expression), 'test');
	if (!test) throw new Error(`expected a test block in ${configPath}`);
	const projects = read(test, 'projects');
	if (!projects) return [nameOf(test)];
	if (!ts.isArrayLiteralExpression(projects)) throw unreadable(projects);
	return projects.elements.map((element) => {
		const entry = read(element, 'test');
		if (!entry) throw unreadable(element);
		return nameOf(entry);
	});
}

/** Every workspace whose tests run in the unit test jobs, with its Vitest config and test script. */
const UNIT_WORKSPACES = [
	['.', 'vitest.tooling.config.ts', 'test:root'],
	['apps/web', 'apps/web/vite.config.ts', 'test:files'],
	['packages/backend', 'packages/backend/vitest.config.ts', 'test:files'],
	['packages/ui', 'packages/ui/vitest.config.ts', 'test:files'],
	['packages/emails', 'packages/emails/vitest.config.ts', 'test:files'],
	['packages/tooling', 'packages/tooling/vitest.config.ts', 'test:files'],
	['packages/eslint-plugin', 'packages/eslint-plugin/vitest.config.ts', 'test:files']
] as const;

describe.skipIf(process.platform === 'win32')('required Unit Tests check', () => {
	const workflow = parseYaml(
		fs.readFileSync(path.join(WORKFLOWS_DIR, 'unit-tests.yml'), 'utf-8')
	) as {
		jobs: Record<
			string,
			{
				name: string;
				steps: Array<{ run?: string }>;
				strategy?: {
					matrix?: {
						include?: Array<{
							workspace: string;
							script: string;
							shard: number;
							count: number;
						}>;
					};
				};
			}
		>;
	};
	const check = Object.values(workflow.jobs).find((job) => job.name === 'Unit Tests');

	const incomplete = ['failure', 'cancelled', 'skipped', ''];
	it.each([
		['success', 'success'],
		...incomplete.map((result) => [result, 'success']),
		...incomplete.map((result) => ['success', result])
	])(
		'reports the shard result %j and the package result %j without accepting missing tests',
		(shards, packages) => {
			const script = check?.steps.find((step) => step.run)?.run;
			expect(script).toBeDefined();
			const execution = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script!], {
				env: { ...sanitizedGitEnv(), SHARD_RESULT: shards, PACKAGE_RESULT: packages },
				encoding: 'utf8',
				timeout: 5_000
			});
			const complete = shards === 'success' && packages === 'success';
			expect(execution.status, `${execution.stdout}${execution.stderr}`).toBe(complete ? 0 : 1);
			if (!complete) expect(execution.stdout).toContain('Every unit test job must pass');
		}
	);

	// A shard job that runs nothing still succeeds under --passWithNoTests, and Bun skips a filter
	// without a match, so a project or a shard missing here would drop its tests unnoticed.
	// Type Check runs this test as well, so removing every tooling row cannot skip it.
	it('runs every Vitest project once, in a complete set of shards or beside other packages', () => {
		const root = path.resolve(import.meta.dirname, '..');
		const projectsOf = ([workspace, config, script]: (typeof UNIT_WORKSPACES)[number]) => {
			const names = vitestProjects(path.join(root, config));
			expect(names.length, `no Vitest project found in ${config}`).toBeGreaterThan(0);
			return names.map((project) => `${workspace} ${script} ${project}`);
		};
		const projectsIn = (name: string) => {
			const workspace = UNIT_WORKSPACES.find(([known]) => known === name);
			if (!workspace) throw new Error(`${name} is no workspace with unit tests`);
			return projectsOf(workspace);
		};
		const packageRuns = (workflow.jobs['package-tests']?.steps ?? []).flatMap(({ run }) =>
			run?.startsWith('bun run ') && run !== 'bun run test:upstream-report' ? [run] : []
		);
		const packaged = packageRuns.flatMap((run) => {
			const several = /^bun run((?: --filter \.\/\S+)+) test:files$/.exec(run);
			expect(several, `unreadable package test command: ${run}`).not.toBeNull();
			return [...several![1]!.matchAll(/ --filter \.\/(\S+)/g)].flatMap(([, filter]) =>
				projectsIn(filter!)
			);
		});

		const shards = workflow.jobs['unit-test-shards'];
		const byWorkspace = Map.groupBy(
			shards?.strategy?.matrix?.include ?? [],
			(row) => row.workspace
		);
		expect([...[...byWorkspace.keys()].flatMap(projectsIn), ...packaged].sort()).toEqual(
			UNIT_WORKSPACES.flatMap(projectsOf).sort()
		);
		for (const [name, rows] of byWorkspace) {
			const script = UNIT_WORKSPACES.find(([known]) => known === name)?.[2];
			const count = rows[0]!.count;
			expect(
				rows.map((row) => [row.script, row.shard, row.count]),
				`${name} shards`
			).toEqual(Array.from({ length: count }, (_, index) => [script, index + 1, count]));
		}
		expect(shards?.steps.map((step) => step.run)).toContain(
			'bun run --cwd ${{ matrix.workspace }} ${{ matrix.script }} --shard=${{ matrix.shard }}/${{ matrix.count }}'
		);
	});
});

describe.skipIf(process.platform === 'win32')('lint job source identity', () => {
	const lintSteps = (() => {
		const workflow = parseYaml(
			fs.readFileSync(path.join(WORKFLOWS_DIR, 'static-checks.yml'), 'utf-8')
		) as { jobs?: Record<string, { steps?: unknown }> };
		const steps = workflow.jobs?.lint?.steps;
		if (!Array.isArray(steps)) throw new TypeError('the lint job carried no step list');
		return steps as Array<{ name?: string; run?: string }>;
	})();

	const guards = lintSteps.filter((step) => step.name?.startsWith('Assert source identity'));

	function git(cwd: string, args: string[]): string {
		const result = spawnSync('git', args, {
			cwd,
			encoding: 'utf-8',
			env: sanitizedGitEnv()
		});
		if (result.status !== 0) throw new Error(result.stderr);
		return result.stdout.trim();
	}

	function fixture(): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-identity-'));
		git(dir, ['init', '-q', '-b', 'main']);
		git(dir, ['config', 'user.email', 'guard@example.test']);
		git(dir, ['config', 'user.name', 'Guard Fixture']);
		git(dir, ['config', 'commit.gpgsign', 'false']);
		fs.writeFileSync(path.join(dir, '.gitignore'), 'generated/\nsrc/env.d.ts\n');
		fs.mkdirSync(path.join(dir, 'src'));
		fs.writeFileSync(path.join(dir, 'src', 'env.d.ts'), 'export {};\n');
		fs.writeFileSync(path.join(dir, 'app.ts'), 'export const version = 1;\n');
		git(dir, ['add', '-A', '-f']);
		git(dir, ['commit', '-q', '-m', 'base']);
		return dir;
	}

	function run(script: string, dir: string, sha: string): { status: number; stderr: string } {
		const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
			cwd: dir,
			env: { ...sanitizedGitEnv(), GITHUB_SHA: sha },
			encoding: 'utf-8',
			maxBuffer: 16 * 1024 * 1024
		});
		return { status: result.status ?? 1, stderr: result.stderr };
	}

	function exec(script: string, dir: string, sha: string): number {
		return run(script, dir, sha).status;
	}

	function onEachGuard(dir: string, sha: string, expected: number): void {
		expect(guards, 'the lint job carries both guard steps').toHaveLength(2);
		for (const guard of guards) {
			expect(exec(String(guard.run), dir, sha), String(guard.name)).toBe(expected);
		}
	}

	function inFixture(body: (dir: string, head: string) => void): void {
		const dir = fixture();
		try {
			body(dir, git(dir, ['rev-parse', 'HEAD']));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}

	it('reasserts the source identity after install and after the checks', () => {
		expect(guards.map((step) => step.name)).toEqual([
			'Assert source identity after install',
			'Assert source identity after checks'
		]);
		const installIndex = lintSteps.findIndex(
			(step) => step.run === 'bun install --frozen-lockfile'
		);
		expect(installIndex).toBeGreaterThanOrEqual(0);
		expect(lintSteps[installIndex + 1]?.name).toBe('Assert source identity after install');
		expect(lintSteps.at(-1)?.name).toBe('Assert source identity after checks');
		expect(String(guards[0]?.run)).toBe(String(guards[1]?.run));
	});

	it('accepts the tree the event commit describes', () => {
		inFixture((dir, head) => onEachGuard(dir, head, 0));
	});

	it('prints the diff of a rewritten tracked file before it fails', () => {
		inFixture((dir, head) => {
			fs.writeFileSync(path.join(dir, 'src', 'env.d.ts'), 'export const generated = true;\n');
			expect(guards, 'the lint job carries both guard steps').toHaveLength(2);
			for (const guard of guards) {
				const result = run(String(guard.run), dir, head);
				expect(result.status, String(guard.name)).toBe(1);
				expect(result.stderr, String(guard.name)).toMatch(/src\/env\.d\.ts \| 2 \+-/);
				expect(result.stderr, String(guard.name)).toContain(
					'-export {};\n+export const generated = true;\n'
				);
			}
		});
	});

	it('bounds the printed diff of a large rewrite', () => {
		inFixture((dir, head) => {
			fs.writeFileSync(
				path.join(dir, 'app.ts'),
				`export const version = 1;\n${'// generated line\n'.repeat(100_000)}`
			);
			for (const guard of guards) {
				const result = run(String(guard.run), dir, head);
				expect(result.status, String(guard.name)).toBe(1);
				expect(result.stderr, String(guard.name)).toMatch(/app\.ts \| 100000 \+/);
				expect(result.stderr.length, String(guard.name)).toBeLessThan(30_000);
			}
		});
	});

	it('rejects a staged change', () => {
		inFixture((dir, head) => {
			fs.writeFileSync(path.join(dir, 'app.ts'), 'export const version = 2;\n');
			git(dir, ['add', 'app.ts']);
			onEachGuard(dir, head, 1);
		});
	});

	it('rejects a new file no ignore rule covers', () => {
		inFixture((dir, head) => {
			fs.writeFileSync(path.join(dir, 'report.txt'), 'left behind\n');
			onEachGuard(dir, head, 1);
		});
	});

	it('accepts ignored generator output', () => {
		inFixture((dir, head) => {
			fs.mkdirSync(path.join(dir, 'generated'));
			fs.writeFileSync(path.join(dir, 'generated', 'out.js'), 'export const built = true;\n');
			onEachGuard(dir, head, 0);
		});
	});

	it('rejects a clean tree once HEAD left the event commit', () => {
		inFixture((dir, head) => {
			fs.writeFileSync(path.join(dir, 'app.ts'), 'export const version = 2;\n');
			git(dir, ['add', '-A']);
			git(dir, ['commit', '-q', '-m', 'second']);
			onEachGuard(dir, head, 1);
		});
	});

	it('fails the job when the index cannot be read at all', () => {
		inFixture((dir, head) => {
			fs.writeFileSync(path.join(dir, '.git', 'index'), 'DIRC');
			expect(git(dir, ['rev-parse', 'HEAD'])).toBe(head);
			expect(guards, 'the lint job carries both guard steps').toHaveLength(2);
			for (const guard of guards) {
				expect(exec(String(guard.run), dir, head), String(guard.name)).not.toBe(0);
			}
		});
	});
});

describe.skipIf(process.platform === 'win32')('preview status writer', () => {
	const report = parsedWorkflow('deploy.yml').jobs.report as {
		steps: Array<{ run?: string; env?: Record<string, string> }>;
	};
	const script = report.steps.find((step) => step.run?.includes('/statuses/'))?.run;
	if (!script) throw new Error('deploy.yml report posts no status');

	/** Runs the step against a fake `gh` that names the pull request as `PULL`. */
	function post(env: Record<string, string>) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-writer-'));
		try {
			const log = path.join(dir, 'gh.log');
			fs.writeFileSync(
				path.join(dir, 'gh'),
				[
					'#!/bin/bash',
					`echo "$*" >> ${JSON.stringify(log)}`,
					'case "$*" in *"/pulls/"*) echo "$PULL" ;; esac'
				].join('\n'),
				{ mode: 0o755 }
			);
			const result = spawnSync(
				'bash',
				['--noprofile', '--norc', '-eo', 'pipefail', '-c', script!],
				{
					cwd: dir,
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						GITHUB_REPOSITORY: REPOSITORY,
						GH_TOKEN: 'token',
						PR_NUMBER: '1276',
						HEAD_SHA: NEWER_HEAD,
						SUITE: 'true',
						STAGE_RESULT: 'success',
						E2E: 'success',
						LIGHTHOUSE: 'success',
						SITE_URL: 'https://renamed-pr-1276.zone.workers.dev',
						WORKERS_SUBDOMAIN: 'zone',
						RUN_URL: 'https://example.test/run',
						PULL: `open ${NEWER_HEAD}`,
						...env
					},
					encoding: 'utf-8',
					timeout: 20_000
				}
			);
			const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : '';
			const calls = text.trim().split('\n');
			return {
				status: result.status,
				posts: calls.filter((call) => call.includes('/statuses/')),
				comments: calls.filter((call) => call.includes('/comments')),
				stdout: result.stdout,
				text
			};
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}

	it('reports both verdicts on the tested head and links its stage', () => {
		const result = post({});
		expect(result.status).toBe(0);
		expect(result.posts).toEqual([
			expect.stringContaining('context=E2E Tests'),
			expect.stringContaining('context=Lighthouse')
		]);
		for (const call of result.posts) {
			expect(call).toContain(`statuses/${NEWER_HEAD}`);
			expect(call).toContain('state=success');
		}
		expect(result.comments).toHaveLength(2);
		expect(result.text).toContain('https://renamed-pr-1276.zone.workers.dev');
	});

	it.each([
		['an off-site URL', 'https://evil.example/pr-1276'],
		['a Worker on another account', 'https://renamed-pr-1276.other.workers.dev'],
		[
			'a URL followed by a newline and Markdown',
			'https://renamed-pr-1276.zone.workers.dev\n[Open](https://evil.example)'
		],
		['a URL with a path', 'https://renamed-pr-1276.zone.workers.dev/en'],
		['no URL', '']
	])('keeps the preview comment and posts both verdicts for %s', (_case, site) => {
		const result = post({ SITE_URL: site });

		expect(result).toMatchObject({ status: 0, comments: [] });
		expect(result.posts).toEqual([
			expect.stringContaining('context=E2E Tests'),
			expect.stringContaining('context=Lighthouse')
		]);
		expect(result.stdout).toContain('::warning::');
		expect(result.text).not.toContain('evil.example');
	});

	it.each([
		['moved to a newer head', `open ${OLDER_HEAD}`],
		['closed', `closed ${NEWER_HEAD}`]
	])('posts nothing once the pull request %s', (_case, pull) => {
		expect(post({ PULL: pull })).toMatchObject({ status: 0, posts: [], comments: [] });
	});

	it.each(['skipped', 'failure', 'cancelled', ''])(
		'fails E2E Tests when the lanes ended %j',
		(e2e) => {
			const result = post({ E2E: e2e, STAGE_RESULT: 'failure' });
			expect(result.posts.find((call) => call.includes('E2E Tests'))).toContain('state=failure');
			expect(result.comments).toEqual([]);
		}
	);

	it.each([
		['success', 'Lighthouse passed on stage pr-1276'],
		['failure', 'Lighthouse failed on stage pr-1276. It blocks no merge, main turns red.'],
		['', 'Lighthouse did not run on stage pr-1276']
	])('reports an audit that ended %j without failing the head', (lighthouse, description) => {
		const call = post({ LIGHTHOUSE: lighthouse }).posts.find((post) =>
			post.includes('context=Lighthouse')
		);
		expect(call).toContain('state=success');
		expect(call).toContain(`description=${description}`);
	});

	it('posts no test verdict for a project without the suite', () => {
		expect(post({ SUITE: 'false' }).posts).toEqual([]);
	});
});

describe('Vitest project names', () => {
	const settingsImport = (names: string, module = SETTINGS_FILE) =>
		`import { ${names} } from ${JSON.stringify(module)};`;
	const CONFIG_IMPORT = `import { defineConfig, mergeConfig } from 'vitest/config';`;
	function projectsOf(
		test: string,
		source = `export default defineConfig({ test: ${test} });`,
		imports = `${CONFIG_IMPORT}\n${settingsImport('sharedTestSettings, toolingTestSettings')}`
	): string[] {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vitest-projects-'));
		try {
			const file = path.join(directory, 'vitest.config.ts');
			fs.writeFileSync(file, `${imports}\n${source}\n`);
			return vitestProjects(file);
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	}

	it.each(Object.entries(SETTINGS))('refuses a write to %s', (_, settings) => {
		expect(() => Object.assign(settings, { name: 'actual' })).toThrow(TypeError);
		expect(() => Object.assign(settings, { projects: undefined })).toThrow(TypeError);
	});

	it.each([
		[
			'vitest.tooling.config.ts of a workspace root',
			`mergeConfig(mergeConfig(sharedTestSettings, toolingTestSettings), {
				exclude: ['apps/**', 'packages/**'],
				sequence: { sequencer: HeavySuiteSequencer }
			})`,
			['tooling']
		],
		[
			'the vite.config.ts of an app',
			`{
				...sharedTestSettings,
				sequence: { sequencer: HeavySuiteSequencer },
				projects: [
					{ extends: true, test: toolingTestSettings },
					{ extends: true, test: { name: 'app', environment: 'jsdom' } }
				]
			}`,
			['tooling', 'app']
		],
		[
			'the vitest.config.ts of a package with scripts and sources',
			`{
				...sharedTestSettings,
				projects: [
					{ extends: true, test: { ...toolingTestSettings, include: ['scripts/**'] } },
					{ extends: true, test: { name: 'backend', environment: 'jsdom' } }
				]
			}`,
			['tooling', 'backend']
		],
		[
			'the vitest.config.ts of a component package',
			`{ ...sharedTestSettings, name: 'ui', environment: 'jsdom' }`,
			['ui']
		],
		[
			'the vitest.config.ts of the tooling package',
			`{
				projects: [
					{
						test: {
							...sharedTestSettings,
							...toolingTestSettings,
							exclude: [...sharedTestSettings.exclude, SHIM_TEST]
						}
					},
					{ test: { ...sharedTestSettings, name: 'tooling-jsdom', environment: 'jsdom' } }
				]
			}`,
			['tooling', 'tooling-jsdom']
		],
		[
			'a test block with a quoted name key',
			`{ ...toolingTestSettings, 'name': 'other' }`,
			['other']
		],
		[
			'the vitest.config.ts of a lint plugin package',
			`{ ...sharedTestSettings, ...toolingTestSettings, exclude: sharedTestSettings.exclude }`,
			['tooling']
		],
		[
			'a test block with quoted projects and test keys',
			`{ name: 'outer', 'projects': [{ 'test': { name: 'inner' } }] }`,
			['inner']
		],
		[
			'a merged test block with a later name',
			`mergeConfig(toolingTestSettings, { name: 'later' })`,
			['later']
		],
		[
			'a config with a projects array below another option',
			`{ projects: [{ test: toolingTestSettings }] }, server: { projects: [] }`,
			['tooling']
		]
	])('names the projects of %s', (_, test, names) => {
		expect(projectsOf(test)).toEqual(names);
	});

	it.each([
		[
			`(() => ({ ...toolingTestSettings, name: 'other' }))()`,
			'cannot read the name of the Vitest project'
		],
		[`{ ...appTestSettings }`, 'cannot read the name of the Vitest project'],
		[`{ ...toolingTestSettings, ['name']: 'other' }`, 'cannot read the name of the Vitest project'],
		[
			`{ ...toolingTestSettings, projects: inlineProjects() }`,
			'cannot read the name of the Vitest project'
		],
		[`{ ...toolingTestSettings, name: projectName }`, 'cannot read the name of the Vitest project'],
		[
			`mergeConfig(sharedTestSettings, { exclude: [] })`,
			'cannot read the name of the Vitest project'
		],
		[
			`{ ...toolingTestSettings, 'projects': inlineProjects() }`,
			'cannot read the name of the Vitest project'
		],
		[`{ ...toolingTestSettings, ['projects']: [] }`, 'cannot read the name of the Vitest project'],
		[
			`{ projects: [{ test: { name: 'seen' } }], ['pro' + 'jects']: [] }`,
			'cannot read the name of the Vitest project'
		],
		[
			`{ projects: [{ test: { name: 'seen' }, ...entry }] }`,
			'cannot read the name of the Vitest project'
		],
		[`{ projects: ['packages/*'] }`, 'cannot read the name of the Vitest project'],
		[`{ projects: [{ extends: true }] }`, 'cannot read the name of the Vitest project'],
		[
			`{ projects: [{ test: { name: 'seen' } }], ...rest }`,
			'cannot read the name of the Vitest project'
		],
		[`{ name: 'seen', ...rest }`, 'cannot read the name of the Vitest project'],
		[
			`mergeConfig(toolingTestSettings, { name: 'actual' }, { name: 'fake' })`,
			'cannot read the name of the Vitest project'
		],
		[
			`mergeConfig({ projects: [{ test: { name: 'one' } }] }, { projects: [] })`,
			'cannot read the name of the Vitest project'
		],
		[`{ ...toolingTestSettings, projects }`, 'cannot read the name of the Vitest project'],
		[
			`{ name: 'outer', get projects() { return inlineProjects(); } }`,
			'cannot read the name of the Vitest project'
		]
	])('refuses the test block %s', (test, message) => {
		expect(() => projectsOf(test)).toThrow(message);
	});

	it.each([
		[`export default defineConfig({ ...base, test: toolingTestSettings });`, ['tooling']],
		[
			`export default defineConfig({ test: toolingTestSettings, server: { test: { name: 'other' } } });`,
			['tooling']
		],
		[
			`export default defineConfig(async () => {
				const local = { test: { name: 'ghost' } };
				const pick = () => {
					return local;
				};
				return { define: { pick }, test: toolingTestSettings };
			});`,
			['tooling']
		]
	])('names the projects of the config %s', (source, names) => {
		expect(projectsOf('', source)).toEqual(names);
	});

	it.each([
		[
			`export default defineConfig({ define: { test: { name: 'ghost' } } });`,
			'expected a test block'
		],
		[
			`export default defineConfig(() => {
				const local = { test: { name: 'ghost' } };
				return { define: { local } };
			});`,
			'expected a test block'
		],
		[
			`export default defineConfig({ test: { name: 'seen' }, ['te' + 'st']: { name: 'actual' } });`,
			'cannot read the name of the Vitest project'
		],
		[
			`export default defineConfig({ test: { name: 'seen' }, ...base });`,
			'cannot read the name of the Vitest project'
		],
		[
			`export default defineConfig({ test: { name: 'seen' }, get test() { return other; } });`,
			'cannot read the name of the Vitest project'
		],
		[`export default defineConfig(config);`, 'cannot read the name of the Vitest project'],
		[
			`export default defineConfig({ test: toolingTestSettings }, overrides);`,
			'cannot read the name of the Vitest project'
		],
		[
			`export default defineConfig(() => ({ test: toolingTestSettings }));`,
			'cannot read the name of the Vitest project'
		],
		[
			`export default defineConfig(() => {
				if (process.env.CI) return { test: toolingTestSettings };
				return { test: { name: 'other' } };
			});`,
			'expected one return value of the config function'
		],
		[
			`export default defineConfig(() => {
				return;
			});`,
			'expected one return value of the config function'
		],
		[`const config = defineConfig({ test: toolingTestSettings });`, 'expected a default export']
	])('refuses the config %s', (source, message) => {
		expect(() => projectsOf('', source)).toThrow(message);
	});

	it.each([
		[
			'a local object named like the shared settings as the test block',
			CONFIG_IMPORT,
			`const toolingTestSettings = { name: 'actual' };
			export default defineConfig({ test: toolingTestSettings });`
		],
		[
			'a local object named like the shared settings in a later spread',
			`${CONFIG_IMPORT}\n${settingsImport('toolingTestSettings')}`,
			`export default defineConfig(() => {
				const toolingTestSettings = { test: { name: 'actual' } };
				return { test: { name: 'seen' }, ...toolingTestSettings };
			});`
		],
		[
			'the shared settings under another name',
			`${CONFIG_IMPORT}\n${settingsImport('sharedTestSettings as toolingTestSettings')}`,
			`export default defineConfig({ test: toolingTestSettings });`
		],
		[
			'settings of another module',
			`${CONFIG_IMPORT}\n${settingsImport('toolingTestSettings', 'node:fs')}`,
			`export default defineConfig({ test: toolingTestSettings });`
		],
		[
			'settings of a missing module',
			`${CONFIG_IMPORT}\n${settingsImport('toolingTestSettings', './vitest-settings.ts')}`,
			`export default defineConfig({ test: toolingTestSettings });`
		],
		[
			'the shared settings as a type-only import',
			`${CONFIG_IMPORT}\nimport type { toolingTestSettings } from ${JSON.stringify(SETTINGS_FILE)};`,
			`export default defineConfig({ test: toolingTestSettings });`
		],
		[
			'the shared settings as a type-only specifier',
			`${CONFIG_IMPORT}\n${settingsImport('type toolingTestSettings')}`,
			`export default defineConfig({ test: toolingTestSettings });`
		],
		[
			'a type-only defineConfig',
			`import type { defineConfig } from 'vitest/config';`,
			`export default defineConfig({ test: { name: 'seen' } });`
		],
		[
			'a local defineConfig',
			'',
			`const defineConfig = (_input) => ({ test: { name: 'actual' } });
			export default defineConfig({ test: { name: 'seen' } });`
		],
		[
			'a local mergeConfig',
			`import { defineConfig } from 'vitest/config';`,
			`const mergeConfig = (first, _second) => first;
			export default defineConfig({ test: mergeConfig({ name: 'actual' }, { name: 'seen' }) });`
		],
		[
			'a defineConfig of another module',
			`import { defineConfig } from './define.ts';`,
			`export default defineConfig({ test: { name: 'seen' } });`
		]
	])('refuses %s', (_, imports, source) => {
		expect(() => projectsOf('', source, imports)).toThrow(
			'cannot read the name of the Vitest project'
		);
	});
});
