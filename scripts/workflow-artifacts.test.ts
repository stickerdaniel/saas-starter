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
	type ConditionStatus,
	type ExpressionContexts,
	type ExpressionValue
} from './github-expression';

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
 */

// Short-lived reports, including retries hidden by an overall successful run.
const DIAGNOSTIC_ARTIFACT_PREFIXES = ['e2e-', 'lighthouse-'];

// Name prefixes of artifacts a machine consumer reads later (deploy manifests,
// audit evidence). They may upload unconditionally and keep the maximum.
const LONG_LIVED_ARTIFACT_PREFIXES = ['create-saas-starter-'];

const DIAGNOSTIC_RETENTION_DAYS = 7;
const MAX_RETENTION_DAYS = 30;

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
			artifactName: step.with?.name ?? null,
			retentionDays: step.with?.['retention-days'] ?? null
		}));
}

const named = (prefixes: readonly string[], artifactName: string) =>
	prefixes.some((prefix) => artifactName.startsWith(prefix));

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
			'runs:',
			'  using: composite',
			'  steps:',
			'    - uses: actions/upload-artifact@v7',
			'      with:',
			'        name: composite',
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
			expect(upload.retentionDays!, label).toBeLessThanOrEqual(MAX_RETENTION_DAYS);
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
				named(LONG_LIVED_ARTIFACT_PREFIXES, upload.artifactName!);
			expect(
				known,
				`${label}: add its name prefix to DIAGNOSTIC_ARTIFACT_PREFIXES or LONG_LIVED_ARTIFACT_PREFIXES`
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

describe('control runner selection', () => {
	// Short control jobs run where CI_CONTROL_RUNNER points, so a fork with its own
	// runners keeps them off the queue of its long jobs; unset, they stay hosted.
	const controlJobs = [
		['check-pr-title.yml', 'check'],
		['require-english-pr.yml', 'english-metadata'],
		['require-regression-guard.yml', 'check'],
		['check-attribution.yml', 'check-bot-coauthors'],
		['static-checks.yml', 'unit-tests'],
		['windows-process-lifecycle.yml', 'runner']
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
	run: RunFixture & { build?: string; associated?: boolean }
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
			conclusion: 'success',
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

// Validation events a pull request causes. deployment_status is listed without
// cases: its payload names no pull request or current head, so such a workflow
// needs an exemption that states how it serializes instead.
const PR_VALIDATION_EVENTS = new Set([...Object.keys(SUPERSEDE_CASES), 'deployment_status']);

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

// A deployment as `gh api repos/stickerdaniel/saas-starter/deployments` returns it,
// with the status the webhook adds, as seen by a job after `prepare` ran.
function deploymentStatusJob(workflow: string, backendKey: string, runId: string) {
	const ref = branchOf(1276);
	const event = {
		action: 'created',
		deployment: { id: 6690704384, sha: NEWER_HEAD, ref, environment: 'Preview', task: 'deploy' },
		deployment_status: {
			state: 'success',
			environment: 'Preview',
			environment_url: 'https://saas-starter-git-preview.vercel.app'
		}
	};
	return {
		...githubContexts(workflow, 'deployment_status', event, `refs/heads/${ref}`, {
			pr: 1276,
			head: NEWER_HEAD,
			runId
		}),
		needs: { prepare: { outputs: { 'backend-key': backendKey } } }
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
	// pull_request_target: each run deploys the fork's preview backend and then
	// tests it, so pushes to one fork PR queue rather than cancel a deploy midway.
	'e2e-fork-preview.yml': (workflow) => {
		const event = (pr: number, head: string, runId: string) =>
			pullRequestEvent(workflow.name!, { pr, head, runId }, 'pull_request_target');
		expectQueuedPerKey(
			workflow.concurrency,
			event(1276, OLDER_HEAD, '1'),
			event(1276, NEWER_HEAD, '2'),
			event(1280, NEWER_HEAD, '3')
		);
	},
	// deployment_status names no pull request or current head, so a workflow group
	// cannot tell a late older deployment from the newest one and would let it
	// cancel the newer run. Only the browser tests queue per preview backend: the
	// final `E2E Tests` writers (e2e-deploy-failed, aggregate) are not ordered, so a
	// same-SHA redeploy can overwrite a newer failure with an older success.
	'e2e-preview-vercel.yml': (workflow) => {
		expect(workflow.concurrency, 'no workflow group may cancel a newer deployment').toBeUndefined();
		expectQueuedPerKey(
			workflow.jobs.exclusive?.concurrency,
			deploymentStatusJob(workflow.name!, 'backend-a', '1'),
			deploymentStatusJob(workflow.name!, 'backend-a', '2'),
			deploymentStatusJob(workflow.name!, 'backend-b', '3')
		);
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
	// Runs only when a pull request closes and deletes its preview backend; a
	// later run for the same pull request waits instead of cancelling a deletion.
	'delete-convex-preview.yml': (workflow) => {
		const [first, second, other] = [
			pullRequestEvent(workflow.name!, { pr: 1276, head: OLDER_HEAD, runId: '1' }),
			pullRequestEvent(workflow.name!, { pr: 1276, head: NEWER_HEAD, runId: '2' }),
			pullRequestEvent(workflow.name!, { pr: 1280, head: NEWER_HEAD, runId: '3' })
		].map((contexts) => resolveConcurrency(workflow.concurrency, contexts));
		expect(second!.group).toBe(first!.group);
		expect(second!.cancel, 'a deletion is never cancelled').toBe(false);
		expect(other!.group).not.toBe(first!.group);
	}
};

describe('pull request run supersession', () => {
	const inScope = [...parsedWorkflows].filter(([, workflow]) =>
		Object.keys(triggers(workflow)).some((event) => PR_VALIDATION_EVENTS.has(event))
	);

	it('finds the pull request validation workflows (parser sanity check)', () => {
		expect(inScope.map(([file]) => file)).toContain('static-checks.yml');
		expect(inScope.map(([file]) => file)).toContain('e2e-preview-cf.yml');
	});

	it.each(Object.keys(SUPERSEDE_EXEMPTIONS))('keeps the exempt behaviour of %s', (file) => {
		SUPERSEDE_EXEMPTIONS[file]!(parsedWorkflow(file));
	});

	const checked = inScope.flatMap(([file, workflow]) =>
		Object.keys(triggers(workflow))
			.filter((event) => PR_VALIDATION_EVENTS.has(event) && !(file in SUPERSEDE_EXEMPTIONS))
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

	// A push's Workers build deletes the branch's Convex preview a minute or two
	// before its check run arrives, so the push itself must cancel the older E2E run.
	it('a push cancels the preview E2E run of the older head build', () => {
		const e2e = parsedWorkflow('e2e-preview-cf.yml');
		const supersede = parsedWorkflow('supersede-preview-e2e.yml');
		const olderBuild = resolveConcurrency(
			e2e.concurrency,
			checkRunEvent(e2e.name!, { pr: 1276, head: OLDER_HEAD, runId: '40809222801' })
		)!.group;
		const push = (run: RunFixture) =>
			resolveConcurrency(supersede.concurrency, pullRequestEvent(supersede.name!, run))!;

		const newer = push({ pr: 1276, head: NEWER_HEAD, runId: '40809070663' });
		expect(newer.group, 'the push joins the older head build run').toBe(olderBuild);
		expect(newer.cancel, 'the push cancels that run').toBe(true);
		const isolated: Array<[string, RunFixture]> = [
			['a rerun of the push', { pr: 1276, head: NEWER_HEAD, runId: '40809070663', attempt: 2 }],
			['another pull request', { pr: 1280, head: NEWER_HEAD, runId: '40809070700' }],
			[
				'a fork branch of the same name',
				{ pr: 1276, head: NEWER_HEAD, runId: '40809070800', headRepo: 'someone/saas-starter' }
			]
		];
		for (const [label, run] of isolated) {
			expect(push(run).group, `${label} must not cancel the head build run`).not.toBe(olderBuild);
		}
	});

	// Closing a pull request deletes its Convex preview within seconds, while the
	// branch's preview E2E run may still be testing it.
	it('every preview deletion cancels the preview E2E run of the branch', () => {
		const actions = (file: string) => triggers(parsedWorkflow(file)).pull_request?.types ?? [];
		const deleting = actions('delete-convex-preview.yml');
		expect(deleting, 'delete-convex-preview.yml names the actions that delete').not.toEqual([]);
		expect(
			actions('supersede-preview-e2e.yml'),
			'supersede-preview-e2e.yml must trigger on every pull_request action that deletes the preview'
		).toEqual(expect.arrayContaining(deleting));
	});
});

interface CheckProducer {
	workflow: string;
	job: string;
	// A check run carries the job's name; a status is posted by a step of the job.
	reports: 'check-run' | 'status';
	// A check run job that aggregates its needs names the step that fails it on a bad result.
	verifier?: string;
}

const checkRun = (workflow: string, job: string, verifier?: string): CheckProducer => ({
	workflow,
	job,
	reports: 'check-run',
	verifier
});
const status = (workflow: string, job: string): CheckProducer => ({
	workflow,
	job,
	reports: 'status'
});

interface RequiredCheck {
	// Jobs that report the check; empty when an external app reports it, because
	// branch protection binds each check to one app and a workflow posts as GitHub Actions.
	producers: readonly CheckProducer[];
}

const fromActions = (...producers: CheckProducer[]): RequiredCheck => ({ producers });

// Mirrors the required status checks of main, each mapped to the jobs that report
// it. A fork with other required checks updates this map alongside its branch
// protection.
const REQUIRED_CHECKS: Record<string, RequiredCheck> = {
	'Lint & Format': fromActions(checkRun('static-checks.yml', 'lint')),
	'Type Check': fromActions(checkRun('static-checks.yml', 'typecheck')),
	'Unit Tests': fromActions(
		checkRun('static-checks.yml', 'unit-tests', 'Require every unit test shard to pass')
	),
	'Upstream Report Tests': fromActions(checkRun('static-checks.yml', 'upstream-report-tests')),
	'Regression Guard Verdict': fromActions(checkRun('require-regression-guard.yml', 'check')),
	'Windows Process Lifecycle': fromActions(
		checkRun('windows-process-lifecycle.yml', 'lifecycle', 'Require a runner selection')
	),
	'PR Title': fromActions(checkRun('check-pr-title.yml', 'check')),
	'English PR Metadata': fromActions(checkRun('require-english-pr.yml', 'english-metadata')),
	'check-bot-coauthors': fromActions(checkRun('check-attribution.yml', 'check-bot-coauthors')),
	'Workers Builds: saas-starter': { producers: [] },
	'E2E Tests': fromActions(
		status('e2e-preview-cf.yml', 'e2e-skipped'),
		status('e2e-preview-cf.yml', 'e2e-build-failed'),
		status('e2e-preview-cf.yml', 'aggregate'),
		status('e2e-preview-vercel.yml', 'e2e-deploy-failed'),
		status('e2e-preview-vercel.yml', 'aggregate'),
		status('e2e-fork-preview.yml', 'aggregate')
	)
};

function neededJobs(job: WorkflowJob): string[] {
	return job.needs === undefined ? [] : typeof job.needs === 'string' ? [job.needs] : job.needs;
}

type NeedResult = 'success' | 'failure' | 'skipped' | 'cancelled';

interface NeedsScenario {
	label: string;
	results: Record<string, NeedResult>;
	runCancelled: boolean;
}

// Every need succeeding, each need alone failing, skipping or being cancelled
// (as a timed-out job is) while the run continues, and the whole run cancelled.
function needsScenarios(needs: string[]): NeedsScenario[] {
	const succeeded = Object.fromEntries(
		needs.map((need): [string, NeedResult] => [need, 'success'])
	);
	return [
		{ label: 'every need succeeded', results: succeeded, runCancelled: false },
		...needs.flatMap((need) =>
			(['failure', 'skipped', 'cancelled'] as const).map((result) => ({
				label: `${need} ended ${result}`,
				results: { ...succeeded, [need]: result },
				runCancelled: false
			}))
		),
		{
			label: 'the run was cancelled',
			results: { ...succeeded, [needs[0]!]: 'cancelled' },
			runCancelled: true
		}
	];
}

// A job's status functions read the results of its needs. A skipped need makes
// success() false, which is why a job without a status function is skipped.
// GitHub's failure() also sees failed ancestors further up; this models direct
// needs only, which holds while an aggregate lists every job it verifies.
function jobStatus(scenario: NeedsScenario): ConditionStatus {
	const results = Object.values(scenario.results);
	return {
		success: !scenario.runCancelled && results.every((result) => result === 'success'),
		failure: results.includes('failure'),
		cancelled: scenario.runCancelled
	};
}

// A step's status functions read the earlier steps of its job, taken as passed
// here (one that fails already fails the job), and the run's cancellation.
function stepStatus(scenario: NeedsScenario): ConditionStatus {
	return { success: !scenario.runCancelled, failure: false, cancelled: scenario.runCancelled };
}

// Conditions that read another context throw, so a new reference extends this model.
function withNeeds(scenario: NeedsScenario): ExpressionContexts {
	const needs = Object.fromEntries(
		Object.entries(scenario.results).map(([need, result]) => [need, { result, outputs: {} }])
	);
	return { needs, steps: {}, env: {} };
}

describe('required check producers', () => {
	const producers = Object.entries(REQUIRED_CHECKS).flatMap(([context, check]) =>
		check.producers.map(
			(producer) => [context, `${producer.workflow} ${producer.job}`, producer] as const
		)
	);

	it.each(producers)('%s is reported by %s', (context, _label, producer) => {
		const job = parsedWorkflow(producer.workflow).jobs[producer.job];
		expect(job, `${producer.workflow} has no job ${producer.job}`).toBeDefined();
		if (producer.reports === 'check-run') expect(job!.name ?? producer.job).toBe(context);
	});

	// GitHub counts a skipped job's check run as passing branch protection, so a
	// check run job that aggregates its needs must run and verify whatever they
	// ended. A status producer that is skipped posts nothing and leaves the check
	// pending instead, so this rule covers check runs only.
	const checkRunProducers = producers.filter(([, , producer]) => producer.reports === 'check-run');

	it.each(checkRunProducers)(
		'%s names its verifier when it has needs (%s)',
		(_context, label, producer) => {
			const job = parsedWorkflow(producer.workflow).jobs[producer.job]!;
			if (neededJobs(job).length > 0) {
				expect(
					producer.verifier,
					`${label} aggregates its needs and must name its verifier`
				).toBeDefined();
			}
		}
	);

	const aggregators = checkRunProducers.filter(([, , producer]) => producer.verifier);

	// A cancelled run may cancel the job as well: its check then reads cancelled,
	// which never passes. Every other outcome must leave the job running.
	it.each(aggregators)(
		'%s still runs when a need does not succeed (%s)',
		(_context, label, producer) => {
			const job = parsedWorkflow(producer.workflow).jobs[producer.job]!;
			const needs = neededJobs(job);
			expect(needs, `${label} aggregates its needs`).not.toHaveLength(0);
			for (const scenario of needsScenarios(needs).filter((each) => !each.runCancelled)) {
				expect(
					runsWhen(job.if, withNeeds(scenario), jobStatus(scenario)),
					`${label} must run when ${scenario.label}`
				).toBe(true);
			}
			expect(job['continue-on-error'], `${label} may not report success over a failure`).toBe(
				undefined
			);
		}
	);

	// A cancelled run keeps an always() job alive but skips each step whose
	// condition relies on the implicit success(), so wherever the job runs the
	// verifier must run too.
	it.each(aggregators)(
		'%s runs its verifier in every outcome (%s)',
		(_context, label, producer) => {
			const job = parsedWorkflow(producer.workflow).jobs[producer.job]!;
			const steps = job.steps ?? [];
			const verifiers = steps.filter((step) => step.name === producer.verifier);
			expect(
				verifiers,
				`${label} must keep exactly one step named ${producer.verifier}`
			).toHaveLength(1);
			const [verifier] = verifiers;
			// The verifier and every step it relies on must run, or it fails for the wrong reason.
			const required = steps.slice(0, steps.indexOf(verifier!) + 1);
			const outcomes = needsScenarios(neededJobs(job)).filter((scenario) =>
				runsWhen(job.if, withNeeds(scenario), jobStatus(scenario))
			);
			for (const scenario of outcomes) {
				for (const step of required) {
					expect(
						runsWhen(step.if, withNeeds(scenario), stepStatus(scenario)),
						`${label} must run step ${step.name ?? steps.indexOf(step)} when ${scenario.label}`
					).toBe(true);
				}
			}
			expect(verifier!['continue-on-error'], `${label} must fail when its verifier fails`).toBe(
				undefined
			);
		}
	);

	// GitHub never starts a workflow whose path filter excludes every changed
	// file, so its required check stays pending and blocks the merge. A producer
	// that only matters for some paths decides inside the job and still reports.
	it.each([...new Set(producers.map(([, , producer]) => producer.workflow))])(
		'%s runs for every change',
		(file) => {
			for (const [event, filter] of Object.entries(triggers(parsedWorkflow(file)))) {
				expect(
					filter.paths ?? filter['paths-ignore'],
					`${file}: on.${event} produces a required check and must not filter paths`
				).toBeUndefined();
			}
		}
	);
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

/** Every workspace whose tests run in the unit shards, with its Vitest config and test script. */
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
		fs.readFileSync(path.join(WORKFLOWS_DIR, 'static-checks.yml'), 'utf-8')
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
							project: string;
							shard: number;
							count: number;
						}>;
					};
				};
			}
		>;
	};
	const check = Object.values(workflow.jobs).find((job) => job.name === 'Unit Tests');

	it.each(['success', 'failure', 'cancelled', 'skipped', ''])(
		'reports the shard result %j without accepting missing tests',
		(result) => {
			const script = check?.steps.find((step) => step.run)?.run;
			expect(script).toBeDefined();
			const execution = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script!], {
				env: { ...sanitizedGitEnv(), SHARD_RESULT: result },
				encoding: 'utf8',
				timeout: 5_000
			});
			expect(execution.status, `${execution.stdout}${execution.stderr}`).toBe(
				result === 'success' ? 0 : 1
			);
			if (result !== 'success') {
				expect(execution.stdout).toContain('Every unit test shard must pass');
			}
		}
	);

	// A shard job that runs nothing still succeeds under --passWithNoTests, so a project or a
	// shard missing from the matrix would drop its tests from the required check unnoticed.
	// Type Check runs this test as well, so removing every tooling row cannot skip it.
	it('runs every Vitest project as one complete set of shards', () => {
		const root = path.resolve(import.meta.dirname, '..');
		const projects = UNIT_WORKSPACES.flatMap(([workspace, config, script]) => {
			const names = vitestProjects(path.join(root, config));
			expect(names.length, `no Vitest project found in ${config}`).toBeGreaterThan(0);
			return names.map((project) => `${workspace} ${script} ${project}`);
		});

		const shards = workflow.jobs['unit-test-shards'];
		const byProject = new Map<string, Array<{ shard: number; count: number }>>();
		for (const row of shards?.strategy?.matrix?.include ?? []) {
			const key = `${row.workspace} ${row.script} ${row.project}`;
			byProject.set(key, [...(byProject.get(key) ?? []), row]);
		}
		expect([...byProject.keys()].sort()).toEqual([...projects].sort());
		for (const [project, rows] of byProject) {
			const count = rows[0]!.count;
			expect(
				rows.map((row) => [row.shard, row.count]),
				`${project} shards`
			).toEqual(Array.from({ length: count }, (_, index) => [index + 1, count]));
		}
		expect(shards?.steps.map((step) => step.run)).toContain(
			'bun run --cwd ${{ matrix.workspace }} ${{ matrix.script }} --project=${{ matrix.project }} --shard=${{ matrix.shard }}/${{ matrix.count }}'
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

describe.skipIf(process.platform === 'win32')('superseded preview E2E cancellation', () => {
	const jobs = parsedWorkflow('e2e-preview-cf.yml').jobs as Record<
		string,
		{ steps: Array<{ name?: string; run?: string }> }
	>;
	const steps = ['prepare', 'aggregate'].map((job) => {
		const step = jobs[job]?.steps.find((candidate) => candidate.name?.includes('superseded'));
		if (!step?.run) throw new Error(`${job} carries no supersession step`);
		return { job, run: step.run };
	});
	const tested = 'a'.repeat(40);

	/** Runs the step against a fake `gh`; a cancel stops the step as the runner would. */
	function run(script: string, branch: string, api: string) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersession-'));
		try {
			const log = path.join(dir, 'gh.log');
			fs.writeFileSync(
				path.join(dir, 'gh'),
				[
					'#!/bin/bash',
					`echo "$*" >> ${JSON.stringify(log)}`,
					'if [ "$1" = run ]; then kill -TERM "$PPID"; exit 0; fi',
					'case "$FAKE_API" in',
					'  HTTP*) echo "gh: failed ($FAKE_API)" >&2; exit 1 ;;',
					'  *) echo "$FAKE_API" ;;',
					'esac'
				].join('\n'),
				{ mode: 0o755 }
			);
			const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
				cwd: dir,
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					GITHUB_REPOSITORY: REPOSITORY,
					GITHUB_RUN_ID: '77',
					E2E_EXPECTED_SHA: tested,
					E2E_BRANCH: branch,
					FAKE_API: api
				},
				encoding: 'utf-8',
				timeout: 10_000
			});
			const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n') : [];
			return { status: result.status, signal: result.signal, calls };
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}

	it.each(steps)('$job keeps a run whose build is still the branch head', ({ run: script }) => {
		expect(run(script, 'feat/x', tested)).toMatchObject({ status: 0, calls: [expect.any(String)] });
		expect(run(script, '', tested)).toMatchObject({ status: 0, calls: [] });
	});

	it.each(steps)('$job cancels a run once its branch moved or was deleted', ({ run: script }) => {
		for (const api of [OLDER_HEAD, 'HTTP 404']) {
			const result = run(script, 'feat/x', api);
			expect(result.signal, api).toBe('SIGTERM');
			expect(result.calls).toEqual([
				`api repos/${REPOSITORY}/git/ref/heads/feat/x --jq .object.sha`,
				'run cancel 77'
			]);
		}
	});

	it.each(steps)('$job fails instead of cancelling when the lookup fails', ({ run: script }) => {
		const result = run(script, 'feat/x', 'HTTP 502');
		expect(result.status).toBe(1);
		expect(result.calls).not.toContain('run cancel 77');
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

	it('reads the one project of the tooling config', () => {
		expect(
			vitestProjects(path.resolve(import.meta.dirname, '../vitest.tooling.config.ts'))
		).toEqual(['tooling']);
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
