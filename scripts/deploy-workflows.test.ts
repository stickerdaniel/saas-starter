// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inPathSets } from '../packages/tooling/src/path-sets';
import {
	interpolate,
	runsWhen,
	type ExpressionContexts,
	type ExpressionValue
} from './github-expression';
import {
	profileJobs,
	profileViolations,
	readWorkflow,
	STAGE_WORKFLOW,
	suiteMarker,
	type Job,
	type Step,
	type Workflow
} from './deploy-workflows';
import { trackedFiles } from './export-profile';
import { PRODUCT } from '../infra/product';
import { resolveStage } from '../infra/stage';
import { SETUP_LAYOUTS } from './template-setup';

const root = resolve(import.meta.dirname, '..');
const REPOSITORY = 'stickerdaniel/saas-starter';
const FORK = 'contributor/saas-starter';
const HEAD = '53788f8c9bb606f1f97426c404d13a8d229b718f';
const BASE = '7ff20deb5c83d5300191b2d8bc97e9d91b456f8e';
const NUMBER = 7;

const pullRequest = (headRepo: string, author: 'User' | 'Bot' = 'User') => ({
	pull_request: {
		number: NUMBER,
		user: { type: author },
		head: { sha: HEAD, repo: { full_name: headRepo } },
		base: { sha: BASE, repo: { full_name: REPOSITORY } }
	},
	repository: { default_branch: 'main' }
});

const EVENTS = {
	'a push to main': { name: 'push', ref: 'refs/heads/main', event: {} },
	'a push to another branch': { name: 'push', ref: 'refs/heads/feature', event: {} },
	'a pull request': {
		name: 'pull_request',
		ref: `refs/pull/${NUMBER}/merge`,
		event: pullRequest(REPOSITORY)
	},
	'a pull request of a bot': {
		name: 'pull_request',
		ref: `refs/pull/${NUMBER}/merge`,
		event: pullRequest(REPOSITORY, 'Bot')
	},
	'a fork pull request': {
		name: 'pull_request',
		ref: `refs/pull/${NUMBER}/merge`,
		event: pullRequest(FORK)
	},
	'a fork pull request target': {
		name: 'pull_request_target',
		ref: 'refs/heads/main',
		event: pullRequest(FORK)
	},
	'a pull request target': {
		name: 'pull_request_target',
		ref: 'refs/heads/main',
		event: pullRequest(REPOSITORY)
	},
	'a dispatch on main': { name: 'workflow_dispatch', ref: 'refs/heads/main', event: {} },
	'a schedule': { name: 'schedule', ref: 'refs/heads/main', event: {} }
} as const;

type EventName = keyof typeof EVENTS;

const contexts = (event: EventName, vars: ExpressionValue = {}): ExpressionContexts => ({
	vars,
	needs: {},
	github: {
		event_name: EVENTS[event].name,
		ref: EVENTS[event].ref,
		event: EVENTS[event].event,
		repository: REPOSITORY,
		sha: BASE
	}
});

const SUCCESS = { success: true, failure: false, cancelled: false };

const files = readdirSync(resolve(root, '.github/workflows')).filter((file) =>
	/\.ya?ml$/.test(file)
);
const workflows = new Map(
	files.map((file) => [
		`.github/workflows/${file}`,
		readWorkflow(root, `.github/workflows/${file}`)
	])
);

const calledWorkflow = (job: Job): Workflow | undefined =>
	job.uses?.startsWith('./') ? workflows.get(job.uses.slice(2)) : undefined;

const environmentName = (job: Job) =>
	typeof job.environment === 'string' ? job.environment : job.environment?.name;

const withInputs = (job: Job, event: EventName, vars?: ExpressionValue) =>
	Object.fromEntries(
		Object.entries(job.with ?? {}).map(([name, value]) => [
			name,
			interpolate(value, contexts(event, vars))
		])
	);

function environments(job: Job, event: EventName, vars?: ExpressionValue): string[] {
	const called = calledWorkflow(job);
	if (!called) {
		const name = environmentName(job);
		return name === undefined ? [] : [String(interpolate(name, contexts(event, vars)))];
	}
	const inputs: ExpressionValue = withInputs(job, event, vars);
	return Object.values(called.jobs).flatMap((inner) => {
		const name = environmentName(inner);
		return name === undefined ? [] : [String(interpolate(name, { inputs }))];
	});
}

const jobs = [...workflows].flatMap(([file, workflow]) =>
	Object.entries(workflow.jobs).map(([id, job]) => ({ file, id, job, workflow }))
);

const PREVIEW_HOST = { DEPLOY_PREVIEW_ORIGIN: 'https://example-previews.dev' };

const runs = (job: Job, event: EventName, vars?: ExpressionValue) =>
	runsWhen(job.if, contexts(event, vars), SUCCESS);

const triggeredBy = (workflow: Workflow, event: EventName) => EVENTS[event].name in workflow.on;

interface Outcome {
	readonly result?: 'success' | 'failure' | 'cancelled';
	readonly outputs?: Readonly<Record<string, string>>;
}

const needsOf = (job: Job) => (typeof job.needs === 'string' ? [job.needs] : (job.needs ?? []));

/** The result of every job of a run, where a skipped or failed need stops a job as GitHub does it. */
function results(
	workflow: Workflow,
	given: ExpressionContexts,
	outcomes: Readonly<Record<string, Outcome>> = {}
): Record<string, string> {
	const done: Record<string, string> = {};
	const ancestors = (id: string): string[] =>
		needsOf(required(workflow.jobs[id], id)).flatMap((need) => [need, ...ancestors(need)]);
	const settle = (id: string): string => {
		if (done[id] !== undefined) return done[id];
		const job = required(workflow.jobs[id], id);
		const before = ancestors(id).map(settle);
		const needs = Object.fromEntries(
			needsOf(job).map((need) => [
				need,
				{
					result: settle(need),
					outputs: settle(need) === 'skipped' ? {} : { ...outcomes[need]?.outputs }
				}
			])
		);
		const status = {
			success: before.every((result) => result === 'success'),
			failure: before.includes('failure'),
			cancelled: false
		};
		return (done[id] = runsWhen(job.if, { ...given, needs }, status)
			? (outcomes[id]?.result ?? 'success')
			: 'skipped');
	};
	for (const id of Object.keys(workflow.jobs)) settle(id);
	return done;
}

const STAGING = { DEPLOY_STAGING: 'preview' };
const PROMOTE_WORKFLOW = '.github/workflows/promote.yml';
const STATUS_WORKFLOW = '.github/workflows/release-status.yml';
const GATED = { gate: { outputs: { sha: HEAD, compat: BASE } } };

describe('production deploy', () => {
	const reaching = (event: EventName, vars: ExpressionValue, ref?: string) =>
		[...workflows].flatMap(([file, workflow]) => {
			if (!triggeredBy(workflow, event)) return [];
			const given = contexts(event, vars);
			const on = ref ? { ...given, github: { ...(given.github as object), ref } } : given;
			const ended = results(workflow, on, GATED);
			return Object.entries(workflow.jobs)
				.filter(
					([id, job]) =>
						ended[id] !== 'skipped' && environments(job, event, vars).includes('production')
				)
				.map(([id]) => `${file}#${id}`);
		});
	const events = Object.keys(EVENTS) as EventName[];

	it('starts on a push to main alone while DEPLOY_STAGING is empty', () => {
		for (const vars of [{}, { DEPLOY_STAGING: '' }] as ExpressionValue[])
			expect(
				Object.fromEntries(
					events.map((event) => [event, reaching(event, vars)]).filter(([, ids]) => ids?.length)
				)
			).toEqual({ 'a push to main': ['.github/workflows/deploy.yml#production'] });
	});

	it('starts by hand on main alone while DEPLOY_STAGING is set', () => {
		expect(
			Object.fromEntries(
				events.map((event) => [event, reaching(event, STAGING)]).filter(([, ids]) => ids?.length)
			)
		).toEqual({
			'a dispatch on main': [`${PROMOTE_WORKFLOW}#gate`, `${PROMOTE_WORKFLOW}#production`]
		});
		expect(reaching('a dispatch on main', STAGING, 'refs/heads/feature')).toEqual([]);
	});

	it('hands production the same secrets on both ways', () => {
		expect(workflows.get(PROMOTE_WORKFLOW)?.jobs.production?.secrets).toEqual(
			workflows.get('.github/workflows/deploy.yml')?.jobs.production?.secrets
		);
	});

	it('holds one queue for both ways', () => {
		const queue = { group: 'deploy-prod', 'cancel-in-progress': false, queue: 'max' };
		expect(workflows.get(PROMOTE_WORKFLOW)?.concurrency).toEqual(queue);
		expect(workflows.get('.github/workflows/deploy.yml')?.jobs.production?.concurrency).toEqual(
			queue
		);
	});
});

describe('staging deploy', () => {
	const deploy = required(workflows.get('.github/workflows/deploy.yml'), 'deploy.yml');
	const staging = required(deploy.jobs.staging, 'staging');

	it('deploys the tip of main with the keys of the environment the variable names', () => {
		expect(runs(staging, 'a push to main', STAGING)).toBe(true);
		expect(withInputs(staging, 'a push to main', STAGING)).toMatchObject({
			stage: 'staging',
			environment: 'preview',
			sha: BASE,
			'tip-ref': 'refs/heads/main',
			audit: 'enforce'
		});
		expect(group(staging, 'a push to main')).toEqual({
			group: 'deploy-staging',
			'cancel-in-progress': false,
			queue: 'max'
		});
	});

	it('starts nothing while the variable is empty', () => {
		for (const event of Object.keys(EVENTS) as EventName[]) {
			const ended = results(deploy, contexts(event));
			expect([ended.staging, ended['staging-record']], event).toEqual(['skipped', 'skipped']);
		}
	});
});

describe('promotion', () => {
	const promote = required(workflows.get(PROMOTE_WORKFLOW), PROMOTE_WORKFLOW);
	const run = (outcomes: Readonly<Record<string, Outcome>>) =>
		results(promote, contexts('a dispatch on main', STAGING), outcomes);
	const served = { outputs: { attempted: 'true', 'site-url': 'https://app.example.test' } };

	it('compares the functions in a job without an environment and without a secret', () => {
		const compat = required(promote.jobs.compat, 'compat');
		expect(environmentName(compat)).toBeUndefined();
		expect(secretsOf(compat)).toEqual(new Set());
		expect(compat.permissions).toEqual({ contents: 'read' });
	});

	it('goes on when nothing is left to compare, and stops on a failed comparison', () => {
		expect(
			run({ gate: { outputs: { sha: HEAD, compat: 'none' } }, production: served })
		).toMatchObject({ compat: 'skipped', production: 'success', record: 'success' });
		expect(run({ ...GATED, production: served })).toMatchObject({
			compat: 'success',
			production: 'success',
			record: 'success'
		});
		for (const result of ['failure', 'cancelled'] as const)
			expect(run({ ...GATED, compat: { result }, production: served })).toMatchObject({
				production: 'skipped',
				record: 'skipped'
			});
	});

	it('fails the comparison when the gate handed over no live commit', () => {
		expect(run({ gate: { outputs: { sha: HEAD } } }).compat).toBe('success');
		const script = promote.jobs.compat?.steps?.find((step) => step.env?.LIVE)?.run;
		const compare = (LIVE: string) =>
			spawnSync('bash', ['-c', `bun() { echo "$CONVEX_COMPAT_BASE"; }\n${script}`], {
				env: { PATH: process.env.PATH, LIVE },
				encoding: 'utf8'
			});
		expect(compare('').status).not.toBe(0);
		expect(compare(`${HEAD} ${BASE}`)).toMatchObject({
			status: 0,
			stdout: [HEAD, BASE].map((sha) => `Comparing with ${sha}\n${sha}\n`).join('')
		});
	});

	it('deploys nothing after a refusal', () => {
		expect(run({ gate: { result: 'failure' } })).toMatchObject({
			compat: 'skipped',
			production: 'skipped',
			record: 'skipped'
		});
	});

	it('fails with a reason while the variable is empty', () => {
		expect(results(promote, contexts('a dispatch on main'))).toMatchObject({
			closed: 'success',
			gate: 'skipped',
			production: 'skipped'
		});
		expect(run({}).closed).toBe('skipped');
	});

	it('hands the approved commit to the deploy, with the second check on', () => {
		const production = required(promote.jobs.production, 'production');
		const given = { ...contexts('a dispatch on main', STAGING), needs: GATED };
		const inputs = Object.fromEntries(
			Object.entries(production.with ?? {}).map(([name, value]) => [
				name,
				interpolate(value, given)
			])
		);
		expect(inputs).toEqual({
			stage: 'prod',
			environment: 'production',
			sha: HEAD,
			promotion: true,
			compared: BASE
		});
	});
});

describe('release status', () => {
	const status = required(workflows.get(STATUS_WORKFLOW), STATUS_WORKFLOW);
	const waiting = required(status.jobs.waiting, 'waiting');
	const promote = required(workflows.get(PROMOTE_WORKFLOW), PROMOTE_WORKFLOW);
	const events = ['a schedule', 'a dispatch on main'] as const;

	it('starts by the clock and by hand while DEPLOY_STAGING is set', () => {
		for (const event of events) {
			expect(triggeredBy(status, event), event).toBe(true);
			expect(results(status, contexts(event, STAGING)), event).toEqual({ waiting: 'success' });
		}
	});

	it('does nothing while DEPLOY_STAGING is empty', () => {
		for (const vars of [{}, { DEPLOY_STAGING: '' }] as ExpressionValue[]) {
			for (const event of events)
				expect(results(status, contexts(event, vars)), event).toEqual({ waiting: 'skipped' });
			expect(results(promote, contexts('a dispatch on main', vars)).waiting).toBe('skipped');
		}
	});

	it('runs after a recorded promotion alone, also with nothing to compare', () => {
		const after = (outcomes: Readonly<Record<string, Outcome>>) =>
			results(promote, contexts('a dispatch on main', STAGING), {
				gate: { outputs: { sha: HEAD, compat: 'none' } },
				production: { outputs: { attempted: 'true', 'site-url': 'https://app.example.test' } },
				...outcomes
			}).waiting;
		expect(after({})).toBe('success');
		expect(after({ record: { result: 'failure' } })).toBe('skipped');
		expect(after({ production: { outputs: { attempted: '' } } })).toBe('skipped');
		expect(after({ gate: { result: 'failure' } })).toBe('skipped');
	});

	it('queues every report, because two at once would open two issues', () => {
		for (const event of events)
			expect(group(waiting, event), event).toEqual({
				group: 'release-status',
				'cancel-in-progress': false,
				queue: 'max'
			});
	});

	it('hands over a limit of 0 hours, and none from the clock', () => {
		const typed = waiting.steps?.find((step) => step.env?.HOURS !== undefined)?.env?.HOURS;
		const hours = (inputs: ExpressionValue) => interpolate(required(typed, 'HOURS'), { inputs });
		expect(hours({ hours: '0' })).toBe('0');
		expect(hours({}) ?? '').toBe('');
	});

	it('writes issues only, without an environment or a secret, and Promote grants the same', () => {
		expect(environmentName(waiting)).toBeUndefined();
		expect(secretsOf(waiting)).toEqual(new Set());
		expect(waiting.permissions).toEqual({
			contents: 'read',
			deployments: 'read',
			issues: 'write',
			'pull-requests': 'read'
		});
		expect(promote.jobs.waiting?.uses).toBe(`./${STATUS_WORKFLOW}`);
		expect(promote.jobs.waiting?.permissions).toEqual(waiting.permissions);
	});
});

describe('deployment records', () => {
	const record = required(workflows.get('.github/workflows/record-deployment.yml'), 'the record');
	const callers = [
		['.github/workflows/deploy.yml', 'staging-record', 'staging', 'a push to main'],
		[PROMOTE_WORKFLOW, 'record', 'production', 'a dispatch on main']
	] as const;
	const url = 'https://app.example.test';

	it.each(callers)('%s#%s writes one only for a release that passed its probe', (...names) => {
		const [file, id, deployed, event] = names;
		const workflow = required(workflows.get(file), file);
		const ended = (outputs: Record<string, string>, result: Outcome['result'] = 'success') =>
			results(workflow, contexts(event, STAGING), { ...GATED, [deployed]: { result, outputs } })[
				id
			];
		expect(ended({ attempted: 'true', 'site-url': url })).toBe('success');
		expect(ended({ attempted: '', 'site-url': url })).toBe('skipped');
		expect(ended({ attempted: 'true', 'site-url': '' }, 'failure')).toBe('skipped');
		expect(ended({ attempted: 'true', 'site-url': url }, 'failure')).toBe('success');
	});

	it.each(callers)('%s#%s names the deployed commit and a red audit', (...names) => {
		const [file, id, deployed, event] = names;
		const job = required(workflows.get(file)?.jobs[id], id);
		const inputs = (result: string) => {
			const needs = { ...GATED, [deployed]: { result, outputs: { 'site-url': url } } };
			return Object.fromEntries(
				Object.entries(job.with ?? {}).map(([name, value]) => [
					name,
					interpolate(value, { ...contexts(event, STAGING), needs })
				])
			);
		};
		expect(inputs('success')).toEqual({
			environment: deployed,
			sha: deployed === 'staging' ? BASE : HEAD,
			'site-url': url,
			state: 'success'
		});
		expect(inputs('failure').state).toBe('failure');
	});

	it('takes the attempt from the deploy job', () => {
		const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
		const { outputs } = stage.on.workflow_call as { outputs: Record<string, { value: string }> };
		expect(
			interpolate(outputs.attempted?.value, {
				jobs: { deploy: { outputs: { attempted: 'true' } } }
			})
		).toBe('true');
	});

	it('runs no repository code and holds no secret', () => {
		const job = required(record.jobs.record, 'record');
		expect(job.permissions).toEqual({ contents: 'read', deployments: 'write' });
		for (const [file, id] of callers)
			expect(workflows.get(file)?.jobs[id]?.permissions, file).toEqual(job.permissions);
		expect((job.steps ?? []).filter((step) => step.uses !== undefined)).toEqual([]);
		expect(environmentName(job)).toBeUndefined();
		expect(secretsOf(job)).toEqual(new Set());
	});

	const OLDER = '1'.repeat(40);
	const write = (
		given: {
			records?: ReadonlyArray<{ id: number; sha: string; states: readonly string[]; by?: string }>;
			orders?: Readonly<Record<string, string>>;
		} = {}
	) => {
		const records = given.records ?? [];
		const gh = `gh() {
			case "$2" in
			*/deployments\\?*) jq -r "$4" <<< "$RECORDS" ;;
			*/statuses\\?*) id=\${2#*/deployments/}; jq --arg id "\${id%%/*}" '.[$id]' <<< "$STATES" | jq -r "$4" ;;
			*/compare/*) jq -re --arg pair "\${2##*/}" '.[$pair] // error("unexpected comparison")' <<< "$ORDERS" ;;
			*) echo "$2 $(jq -c .)" >&2; echo 7 ;;
			esac
		}`;
		const { stderr, status } = spawnSync(
			'bash',
			['-c', `${gh}\n${record.jobs.record?.steps?.[0]?.run}`],
			{
				env: {
					PATH: process.env.PATH,
					GITHUB_REPOSITORY: REPOSITORY,
					ENVIRONMENT: 'staging',
					SHA: HEAD,
					SITE_URL: url,
					STATE: 'success',
					RUN_URL: 'https://github.com/run',
					RECORDS: JSON.stringify(
						records.map(({ id, sha, by = 'github-actions[bot]' }) => ({
							id,
							sha,
							creator: { login: by }
						}))
					),
					STATES: JSON.stringify(
						Object.fromEntries(
							records.map(({ id, states }) => [id, states.map((state) => ({ state }))])
						)
					),
					ORDERS: JSON.stringify(given.orders ?? {})
				},
				encoding: 'utf8'
			}
		);
		const requests = stderr
			.trim()
			.split('\n')
			.filter(Boolean)
			.map(
				(line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)] as const
			);
		return { status, requests };
	};

	it('records the exact commit and leaves older records alone', () => {
		const { status, requests } = write();
		expect(status).toBe(0);
		expect(requests.map(([route, body]) => [route, JSON.parse(body) as unknown])).toEqual([
			[
				`repos/${REPOSITORY}/deployments`,
				{
					ref: HEAD,
					environment: 'staging',
					auto_merge: false,
					required_contexts: [],
					production_environment: false
				}
			],
			[
				`repos/${REPOSITORY}/deployments/7/statuses`,
				{
					state: 'success',
					environment_url: url,
					log_url: 'https://github.com/run',
					auto_inactive: false
				}
			]
		]);
	});

	it('writes nothing for a commit that a newer served record contains', () => {
		expect(
			write({
				records: [
					{ id: 4, sha: OLDER, states: ['success'] },
					{ id: 5, sha: BASE, states: ['inactive', 'success'] },
					{ id: 6, sha: OLDER, states: ['failure'] }
				],
				orders: { [`${HEAD}...${BASE}`]: 'ahead' }
			})
		).toEqual({ status: 0, requests: [] });
	});

	it.each([
		['an older commit', [{ id: 5, sha: BASE, states: ['success'] }], 'behind'],
		['the same commit', [{ id: 5, sha: HEAD, states: ['success'] }], 'identical'],
		['a newer commit that never served', [{ id: 5, sha: BASE, states: ['failure'] }], undefined],
		[
			'a newer commit in a deployment of another writer',
			[{ id: 5, sha: BASE, states: ['success'], by: 'vercel[bot]' }],
			undefined
		]
	] as const)('writes one after %s', (_case, records, order) => {
		const orders = order ? { [`${HEAD}...${records[0].sha}`]: order } : {};
		const { status, requests } = write({ records, orders });
		expect(status).toBe(0);
		expect(requests).toHaveLength(2);
	});

	it('fails without a record when the comparison is unreadable', () => {
		const { status, requests } = write({ records: [{ id: 5, sha: BASE, states: ['success'] }] });
		expect(status).not.toBe(0);
		expect(requests.filter(([route]) => route.startsWith('repos/'))).toEqual([]);
	});
});

const PULL_REQUEST_CODE = /pull_request\.head\.sha|inputs\.sha/;

const checksOutPullRequestCode = (job: Job) =>
	(job.steps ?? []).some(
		(step) =>
			step.uses?.startsWith('actions/checkout@') &&
			PULL_REQUEST_CODE.test(String(step.with?.ref ?? ''))
	);

const writes = (permissions: Job['permissions']) =>
	typeof permissions === 'string'
		? permissions !== 'read-all'
		: Object.entries(permissions ?? {}).some(([, access]) => access === 'write');

describe('pull request code', () => {
	const runners = jobs.filter(({ job }) => checksOutPullRequestCode(job));

	it('finds the jobs that run pull request code (parser sanity check)', () => {
		expect(runners.map(({ id }) => id)).toEqual(
			expect.arrayContaining(['deploy', 'exclusive', 'public', 'lighthouse'])
		);
	});

	it('runs in jobs that hold no write permission', () => {
		for (const { file, id, job, workflow } of runners) {
			const permissions = job.permissions ?? workflow.permissions;
			expect(permissions, `${file}#${id} limits its token`).toBeDefined();
			expect(writes(permissions), `${file}#${id}`).toBe(false);
		}
	});

	it('reaches its called jobs only through callers that hold no write permission', () => {
		for (const { file, id, job, workflow } of jobs) {
			const called = calledWorkflow(job);
			if (!called || !Object.values(called.jobs).some(checksOutPullRequestCode)) continue;
			const permissions = job.permissions ?? workflow.permissions;
			expect(permissions, `${file}#${id} limits its token`).toBeDefined();
			expect(writes(permissions), `${file}#${id}`).toBe(false);
		}
	});

	it.each([
		['without a preview host', {}],
		['with a preview host', PREVIEW_HOST]
	])('runs a fork only in jobs behind the fork-preview approval %s', (_case, vars) => {
		const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
		const approved = (id: string): boolean => {
			const job = required(stage.jobs[id], id);
			const needs = typeof job.needs === 'string' ? [job.needs] : (job.needs ?? []);
			return environmentName(job) !== undefined || needs.some(approved);
		};
		const forkCallers = jobs.filter(
			({ job, workflow }) =>
				triggeredBy(workflow, 'a fork pull request target') &&
				runs(job, 'a fork pull request target', vars) &&
				calledWorkflow(job) === stage
		);
		expect(forkCallers.map(({ id }) => id)).toEqual(['fork']);
		for (const { job } of forkCallers) {
			expect(environments(job, 'a fork pull request target')).toEqual(
				expect.arrayContaining(['fork-preview'])
			);
			expect(
				environments(job, 'a fork pull request target').every((name) => name === 'fork-preview')
			).toBe(true);
		}
		for (const [id, job] of Object.entries(stage.jobs))
			if (checksOutPullRequestCode(job)) expect(approved(id), id).toBe(true);
	});

	it('reports from a job that checks out only the base', () => {
		for (const { file, id, job, workflow } of jobs) {
			if (!writes(job.permissions) || !triggeredBy(workflow, 'a fork pull request target'))
				continue;
			for (const step of job.steps ?? [])
				if (step.uses?.startsWith('actions/checkout@'))
					expect(step.with?.ref, `${file}#${id}`).toBe('${{ github.event.pull_request.base.sha }}');
			expect(
				(job.steps ?? []).some((step) => step.uses?.startsWith('./')),
				`${file}#${id} runs a local action`
			).toBe(false);
		}
	});
});

function required<T>(value: T | undefined, name: string): T {
	if (value === undefined) throw new Error(`${name} is missing`);
	return value;
}

const STAGE_ACTION = '.github/actions/deploy-stage/action.yml';

interface Action {
	readonly outputs: Record<string, { readonly value: string }>;
	readonly runs: {
		readonly steps: ReadonlyArray<{ readonly id?: string; readonly env?: Record<string, string> }>;
	};
}

const readAction = () => readWorkflow(root, STAGE_ACTION) as unknown as Action;

const group = (job: Job, event: EventName, matrix: ExpressionValue = {}) => {
	const concurrency = required(job.concurrency, 'concurrency');
	return {
		group: interpolate(concurrency.group, { ...contexts(event), matrix }),
		'cancel-in-progress': concurrency['cancel-in-progress'],
		queue: concurrency.queue
	};
};

describe('Access service token', () => {
	const stage = readWorkflow(root, STAGE_WORKFLOW);
	const ACCESS_ENV = {
		CF_ACCESS_CLIENT_ID: '${{ secrets.CF_ACCESS_CLIENT_ID }}',
		CF_ACCESS_CLIENT_SECRET: '${{ secrets.CF_ACCESS_CLIENT_SECRET }}'
	};

	it('reaches the stage probe', () => {
		const deploy = stage.jobs.deploy?.steps?.find((step) => step.id === 'stage');

		expect(deploy?.env).toMatchObject(ACCESS_ENV);
	});

	it('reaches the landing page audit', () => {
		const audit = stage.jobs.lighthouse?.steps?.find((step) =>
			step.run?.includes('scripts/lighthouse-budget.ts')
		);

		expect(audit?.env).toMatchObject(ACCESS_ENV);
	});
});

describe('landing page audit', () => {
	const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
	const lighthouse = required(stage.jobs.lighthouse, 'lighthouse');
	const step = required(
		lighthouse.steps?.find(({ id }) => id === 'audit'),
		'the audit step'
	);

	/** Every audit an event starts, with whether a failed one leaves its job green. */
	const audits = (event: EventName, vars?: ExpressionValue) =>
		jobs.flatMap(({ job, workflow }) => {
			if (calledWorkflow(job) !== stage || !triggeredBy(workflow, event) || !runs(job, event, vars))
				return [];
			const { audit = '' } = withInputs(job, event, vars) as { audit?: string };
			const needs = { deploy: { result: 'success', outputs: { audit, attempted: 'true' } } };
			return runsWhen(lighthouse.if, { needs }, SUCCESS)
				? [{ audit, tolerated: interpolate(step['continue-on-error'], { needs }) }]
				: [];
		});

	it.each(['a pull request', 'a fork pull request target'] as const)(
		'reports a failed audit of %s without failing its job',
		(event) => {
			expect(audits(event)).toEqual([{ audit: 'report', tolerated: true }]);
		}
	);

	it.each([
		['production', {}],
		['staging', STAGING]
	])('fails the %s run of a push on a failed audit', (_stage, vars) => {
		expect(audits('a push to main', vars)).toEqual([{ audit: 'enforce', tolerated: false }]);
	});

	it('starts none after a production run that deployed nothing', () => {
		const needs = { deploy: { result: 'success', outputs: { audit: 'enforce', attempted: '' } } };
		expect(runsWhen(lighthouse.if, { needs }, SUCCESS)).toBe(false);
	});
});

describe('preview report', () => {
	const deploy = required(workflows.get('.github/workflows/deploy.yml'), 'deploy.yml');
	const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
	const reported = required(
		deploy.jobs.report?.steps?.find((step) => step.env?.SITE_URL !== undefined)?.env,
		'the report env'
	).SITE_URL;
	const called = (stage.on.workflow_call as { outputs: Record<string, { value: string }> }).outputs[
		'site-url'
	]?.value;
	const probed = (stage.jobs.deploy as Job & { outputs: Record<string, string> }).outputs[
		'site-url'
	];

	it.each([
		['a pull request', 'https://same-repo-pr-7.zone.workers.dev'],
		['a fork pull request target', 'https://fork-pr-7.zone.workers.dev']
	] as const)('names the site that the probe of %s read from the stage', (event, site) => {
		const probe = { probe: { outputs: { 'site-url': site } } };
		const action = interpolate(
			required(readAction().outputs['site-url'], 'action site-url').value,
			{
				steps: probe
			}
		);
		const steps = { stage: { outputs: { 'site-url': action } } };
		const jobs = { deploy: { outputs: { 'site-url': interpolate(probed, { steps }) } } };
		const output = interpolate(called, { jobs });
		const needs = {
			'pull-request': {
				outputs: { 'site-url': event === 'a pull request' ? output : '' }
			},
			fork: { outputs: { 'site-url': event === 'a pull request' ? '' : output } }
		};

		expect(interpolate(reported, { ...contexts(event), needs })).toBe(site);
	});
});

describe('stage writers', () => {
	const deploy = required(workflows.get('.github/workflows/deploy.yml'), 'deploy.yml');
	const cleanup = required(workflows.get('.github/workflows/preview-cleanup.yml'), 'cleanup');
	const queued = { group: `deploy-pr-${NUMBER}`, 'cancel-in-progress': false, queue: 'max' };

	it('queues the deploy of either admission and the cleanup of one pull request in one group', () => {
		expect(group(required(deploy.jobs['pull-request'], 'pull-request'), 'a pull request')).toEqual(
			queued
		);
		expect(group(required(deploy.jobs.fork, 'fork'), 'a fork pull request target')).toEqual(queued);
		expect(
			group(required(cleanup.jobs.destroy, 'destroy'), 'a fork pull request target', {
				number: NUMBER
			})
		).toEqual(queued);
	});

	it('holds the group on the admitted job only, so a skipped event cancels no pending run', () => {
		expect(deploy.concurrency).toBeUndefined();
		expect(cleanup.concurrency).toBeUndefined();
		const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
		expect(stage.concurrency).toBeUndefined();
		for (const [id, job] of Object.entries(stage.jobs)) expect(job.concurrency, id).toBeUndefined();
		for (const [id, job] of Object.entries(deploy.jobs))
			if (calledWorkflow(job)) expect(job.if, `${id} has an admission condition`).toBeDefined();
	});

	it('admits each pull request event through exactly one job', () => {
		for (const event of [
			'a pull request',
			'a fork pull request',
			'a fork pull request target',
			'a pull request target'
		] as const) {
			const admitted = Object.entries(deploy.jobs)
				.filter(
					([, job]) =>
						calledWorkflow(job) &&
						runs(job, event) &&
						withInputs(job, event).stage === `pr-${NUMBER}`
				)
				.map(([id]) => id);
			expect(admitted, event).toEqual(
				event === 'a pull request'
					? ['pull-request']
					: event === 'a fork pull request target'
						? ['fork']
						: []
			);
		}
	});

	it('runs the cleanup from the base branch', () => {
		for (const [id, job] of Object.entries(cleanup.jobs))
			for (const step of job.steps ?? [])
				if (step.uses?.startsWith('actions/checkout@'))
					expect(step.with?.ref, id).toBe('${{ github.event.repository.default_branch }}');
	});
});

const secretsOf = (job: Job) =>
	new Set(
		[...JSON.stringify(job).matchAll(/\bsecrets\b(?:\.(\w+))?/g)].map(
			([text, name]) => name ?? text
		)
	);

const cloudflareNames = (workflow: Workflow, job: Job) =>
	[workflow, job, ...(job.steps ?? [])]
		.flatMap(({ env }) => Object.keys(env ?? {}))
		.filter((name) => /^(CLOUDFLARE|CF)_/.test(name));

describe('Docker preview', () => {
	const preview = required(workflows.get('.github/workflows/docker-preview.yml'), 'docker-preview');
	const cleanup = required(workflows.get('.github/workflows/preview-cleanup.yml'), 'cleanup');
	const branch = required(preview.jobs.branch, 'branch');
	const deploy = required(preview.jobs.deploy, 'deploy');
	const comment = required(preview.jobs.comment, 'comment');
	const stage = required(
		deploy.steps?.find((step) => step.uses === './.github/actions/deploy-stage'),
		'the stage step'
	);

	it('deploys only a pull request of this repository by a person, once the host is set', () => {
		const admitted = (vars?: ExpressionValue) =>
			(Object.keys(EVENTS) as EventName[]).filter(
				(event) => triggeredBy(preview, event) && runs(branch, event, vars)
			);
		expect(admitted(PREVIEW_HOST)).toEqual(['a pull request']);
		expect(admitted()).toEqual([]);
	});

	it('reaches the host and its secrets only after the check of the branch', () => {
		expect(environmentName(branch)).toBeUndefined();
		expect(secretsOf(branch)).toEqual(new Set());
		expect(deploy.needs).toBe('branch');
		const started = (current: string) =>
			runsWhen(deploy.if, { needs: { branch: { outputs: { current } } } }, SUCCESS);
		expect([started('true'), started('')]).toEqual([true, false]);
	});

	it('waits in the group of the host cleanup and holds the environment of the host', () => {
		const host = required(cleanup.jobs.host, 'host');
		expect(group(deploy, 'a pull request')).toEqual(group(host, 'a pull request target'));
		expect(environments(deploy, 'a pull request')).toEqual(['preview-host']);
	});

	it('comments from a job that runs no pull request code and holds no secret', () => {
		expect(comment.permissions).toEqual({ 'pull-requests': 'write' });
		expect((comment.steps ?? []).filter((step) => step.uses !== undefined)).toEqual([]);
		expect(comment.needs).toBe('deploy');
		expect(environmentName(comment)).toBeUndefined();
		expect(secretsOf(comment)).toEqual(new Set());
	});

	it('hands both results of the deploy to the comment', () => {
		const { outputs } = deploy as Job & { outputs: Record<string, string> };
		const passed = (outcome: Record<string, string>) => {
			const probed = {
				deploy: { outputs: { refused: outcome.refused ?? '' } },
				probe: { outputs: { 'site-url': outcome.site ?? '' } }
			};
			const action = Object.fromEntries(
				Object.keys(outputs).map((name) => [
					name,
					interpolate(required(readAction().outputs[name], name).value, { steps: probed })
				])
			);
			const steps = { stage: { outputs: action } };
			const needs = {
				deploy: {
					outputs: Object.fromEntries(
						Object.entries(outputs).map(([name, value]) => [name, interpolate(value, { steps })])
					)
				}
			};
			const env = comment.steps?.[0]?.env;
			return [env?.SITE_URL, env?.REFUSED].map((value) => interpolate(value, { needs }));
		};
		const site = 'https://slot-1.example-previews.dev';
		expect(passed({ site })).toEqual([site, '']);
		expect(passed({ refused: 'true' })).toEqual(['', 'true']);
	});

	it('holds no Cloudflare credential, and adopts the stage with its state on the runner', () => {
		expect(cloudflareNames(preview, deploy)).toEqual([]);
		expect([...secretsOf(deploy)].filter((name) => /^(CLOUDFLARE|CF)_/.test(name))).toEqual([]);
		expect(stage.env).toMatchObject({ DEPLOY_STATE: 'local', DEPLOY_ADOPT: '1' });
	});

	it('passes every value that the backend of a host stage takes', () => {
		const withoutSuite = PRODUCT.backend.convexEnv.filter(
			(name) => name !== 'AUTH_E2E_TEST_SECRET'
		);
		expect(Object.keys(stage.env ?? {})).toEqual(
			expect.arrayContaining([
				'DEPLOY_DOCKER_ENDPOINT',
				'DEPLOY_PREVIEW_ORIGIN',
				'CONVEX_INSTANCE_SECRET',
				...withoutSuite
			])
		);
	});
});

describe('preview host cleanup', () => {
	const cleanup = required(workflows.get('.github/workflows/preview-cleanup.yml'), 'cleanup');
	const host = required(cleanup.jobs.host, 'host');
	const env = (id: string) =>
		required(
			cleanup.jobs[id]?.steps?.find((step) => /cleanup\.ts (host|destroy)/.test(step.run ?? ''))
				?.env,
			`${id} env`
		);
	const value = (id: string, name: string, event: EventName, inputs: ExpressionValue = {}) =>
		interpolate(env(id)[name], { ...contexts(event), inputs });

	it('runs on every trigger once the host variable is set, and never before', () => {
		const events = (Object.keys(EVENTS) as EventName[]).filter((event) =>
			triggeredBy(cleanup, event)
		);
		expect(events.filter((event) => runs(host, event, PREVIEW_HOST))).toEqual(events);
		expect(events.filter((event) => runs(host, event))).toEqual([]);
	});

	it('queues every run in the one group of the host, in its own environment', () => {
		const groups = (['a pull request target', 'a schedule', 'a dispatch on main'] as const).map(
			(event) => group(host, event)
		);
		expect(groups).toEqual(
			groups.map(() => ({
				group: 'deploy-preview-host',
				'cancel-in-progress': false,
				queue: 'max'
			}))
		);
		expect(environmentName(host)).toBe('preview-host');
	});

	it('passes every input that a stage of the host reads', () => {
		const samples: Record<string, string> = {
			DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@previews.example.test',
			DEPLOY_PREVIEW_ORIGIN: 'https://example-previews.dev'
		};
		const given = Object.fromEntries(
			Object.keys(env('host')).map((name) => [name, samples[name] ?? ''])
		);
		const command = host.steps?.find((step) => step.run?.includes('cleanup.ts host'))?.run;
		const { stdout } = spawnSync('bash', ['-c', `bun() { env; }\n${command}`], {
			env: { PATH: process.env.PATH, ...given },
			encoding: 'utf8'
		});
		const passed = Object.fromEntries(
			stdout.split('\n').map((line) => [line.split('=')[0]!, line.slice(line.indexOf('=') + 1)])
		);
		expect(resolveStage('selfhost-pr-7', passed, (_kind, url) => url).pullRequest).toBe(7);
		expect(passed.ALCHEMY_STATE_PASSPHRASE).toMatch(/^[0-9a-f]{64}$/);
	});

	it('holds the SSH secrets alone, no Cloudflare credential, and keeps its state on the runner', () => {
		expect(secretsOf(host)).toEqual(new Set(['DEPLOY_SSH_KEY', 'DEPLOY_SSH_GATE']));
		expect(cloudflareNames(cleanup, host)).toEqual([]);
		expect(value('host', 'DEPLOY_STATE', 'a schedule')).toBe('local');
	});

	it('reports a failure from a job that may only write issues and runs no repository code', () => {
		const report = required(cleanup.jobs['host-report'], 'host-report');
		expect(report.permissions).toEqual({ issues: 'write' });
		expect(environmentName(report)).toBeUndefined();
		expect(secretsOf(report)).toEqual(new Set());
		expect((report.steps ?? []).filter((step) => step.uses !== undefined)).toEqual([]);
	});

	it('names the stage of the closed pull request, and no stage on a sweep', () => {
		expect(value('host', 'STAGE', 'a pull request target')).toBe(`selfhost-pr-${NUMBER}`);
		expect(value('host', 'STAGE', 'a schedule')).toBe('');
	});

	it.each([
		['retire-host', { host: '1', destroy: '' }],
		['retire-all', { host: '', destroy: '1' }]
	])('retires open stages of one kind only with %s', (input, retired) => {
		const inputs = { 'retire-host': false, 'retire-all': false, [input]: true };
		expect({
			host: value('host', 'RETIRE', 'a dispatch on main', inputs),
			destroy: value('destroy', 'RETIRE', 'a dispatch on main', inputs)
		}).toEqual(retired);
	});
});

describe('preview host expiry', () => {
	const host = required(
		workflows
			.get('.github/workflows/preview-cleanup.yml')
			?.jobs.host?.steps?.find((step) => step.run?.includes('cleanup.ts host')),
		'the host cleanup step'
	);
	const command = (event: EventName, inputs: ExpressionValue = {}) => {
		const env = Object.fromEntries(
			['STAGE', 'RETIRE', 'EXPIRE_AFTER_DAYS'].map((name) => [
				name,
				String(interpolate(host.env?.[name], { ...contexts(event), inputs }) ?? '')
			])
		);
		const { stdout } = spawnSync('bash', ['-c', `bun() { printf '<%s>' "$@"; }\n${host.run}`], {
			env: { PATH: process.env.PATH, ...env },
			encoding: 'utf8'
		});
		return stdout;
	};

	it.each(['0', '30', '7 d'])('passes the dispatched limit %s to the cleanup as given', (days) => {
		expect(command('a dispatch on main', { 'expire-after-days': days })).toBe(
			`<infra/cleanup.ts><host><--expire-after-days><${days}>`
		);
	});

	it('leaves the limit to the product on a schedule, a close and an empty dispatch', () => {
		expect(command('a schedule')).toBe('<infra/cleanup.ts><host>');
		expect(command('a dispatch on main', { 'expire-after-days': '' })).toBe(
			'<infra/cleanup.ts><host>'
		);
		expect(command('a pull request target')).toBe(
			`<infra/cleanup.ts><host><--stage><selfhost-pr-${NUMBER}>`
		);
	});
});

describe('self-hosted rehearsals', () => {
	const deploy = required(workflows.get('.github/workflows/deploy.yml'), 'deploy.yml');
	const rehearsal = required(
		workflows.get('.github/workflows/selfhost-rehearsal.yml'),
		'selfhost-rehearsal.yml'
	);
	const rehearsals = ['selfhost-preview', 'selfhost-external', 'selfhost-shared'] as const;
	const e2eRun = readWorkflow(root, '.github/actions/e2e-run/action.yml') as unknown as {
		readonly runs: {
			readonly steps: ReadonlyArray<{ readonly with?: Readonly<Record<string, unknown>> }>;
		};
	};
	const artifact = (evidence: string) =>
		String(
			interpolate(
				required(
					e2eRun.runs.steps.find((step) => step.with?.['retention-days'] !== undefined)?.with?.name,
					'evidence upload'
				),
				{
					github: { run_id: '42', run_attempt: '1' },
					inputs: { evidence, lane: 'full', shard: '1' }
				}
			)
		);
	const glob = (pattern: string) =>
		new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
	const pattern = (job: Job | undefined) =>
		String(
			interpolate(
				required(
					job?.steps?.find((step) => step.uses?.startsWith('actions/download-artifact@'))?.with
						?.pattern,
					'download pattern'
				),
				{ github: { run_id: '42', run_attempt: '1' } }
			)
		);

	it('rehearses the self-hosted stages on every pull request without an environment or a secret', () => {
		expect(Object.keys(rehearsal.on)).toEqual(['pull_request']);
		expect(rehearsal.permissions).toEqual({});
		for (const id of rehearsals) {
			const job = required(rehearsal.jobs[id], id);
			expect(
				(Object.keys(EVENTS) as EventName[]).filter(
					(event) => triggeredBy(rehearsal, event) && runs(job, event)
				),
				id
			).toEqual(['a pull request', 'a pull request of a bot', 'a fork pull request']);
			expect(environmentName(job), id).toBeUndefined();
			expect(JSON.stringify(job), id).not.toContain('secrets.');
		}
	});

	it('runs the suite and the verdicts in parallel jobs that both check the backend', () => {
		const job = required(rehearsal.jobs['selfhost-preview'], 'selfhost-preview');
		const strategy = job.strategy as {
			readonly 'fail-fast': boolean;
			readonly matrix: { readonly include: ReadonlyArray<{ name: string; stage: string }> };
		};
		const stageAction = readWorkflow(
			root,
			'.github/actions/deploy-stage/action.yml'
		) as unknown as {
			readonly runs: { readonly steps: readonly Step[] };
		};
		const TASKS = {
			plant: 'infra/selfhost.ts plant',
			verdicts: 'infra/selfhost.ts --stage',
			suite: './.github/actions/e2e-run',
			reconcile: 'e2e-ci.ts reconcile',
			backend: 'oom_kill',
			cleanup: 'infra/selfhost.ts cleanup'
		};
		const tasks = (steps: readonly Step[], given: ExpressionContexts): string[] =>
			steps
				.filter((step) =>
					runsWhen(
						typeof step.if === 'string'
							? step.if.replace(/hashFiles\([^)]*\)/g, "'found'")
							: step.if,
						given,
						SUCCESS
					)
				)
				.flatMap((step) => {
					if (step.uses !== './.github/actions/deploy-stage')
						return Object.entries(TASKS).flatMap(([task, text]) =>
							`${step.uses ?? ''}${step.run ?? ''}`.includes(text) ? [task] : []
						);
					return tasks(stageAction.runs.steps, {
						env: {},
						inputs: {
							entry: 'deploy',
							attach: '',
							...Object.fromEntries(
								Object.entries(step.with ?? {}).map(([name, value]) => [
									name,
									interpolate(value, { ...given, env: {} })
								])
							)
						},
						steps: {
							info: { outputs: { web: 'docker', backend: 'selfHosted' } },
							deploy: { outputs: { attempted: 'true' } },
							probe: { outcome: 'success' },
							destroy: { outcome: 'success' }
						}
					});
				});

		expect(
			strategy.matrix.include.map((matrix) =>
				tasks(job.steps ?? [], {
					matrix,
					vars: {},
					steps: {
						trigger: { outputs: { deploy: 'true' } },
						stage: { outputs: { attempted: 'true' } }
					}
				})
			)
		).toEqual([
			['suite', 'reconcile', 'backend'],
			['plant', 'verdicts', 'backend', 'cleanup']
		]);
		expect(strategy['fail-fast'], 'a red suite cancels no verdict, and the reverse').toBe(false);
	});

	it('lets E2E_FULL_SUITE start the suite on every pull request and no other rehearsal', () => {
		const started = rehearsals.flatMap((id) => {
			const job = required(rehearsal.jobs[id], id);
			const matrix = (job.strategy as { matrix?: { include: Array<{ name: string }> } } | undefined)
				?.matrix;
			return (matrix?.include ?? [{ name: id }])
				.filter((entry) =>
					job.steps?.some(
						(step) =>
							step.run?.includes('FULL_SUITE=true') &&
							runsWhen(
								step.if,
								{ matrix: entry, github: { job: id }, vars: { E2E_FULL_SUITE: 'selfhost' } },
								SUCCESS
							)
					)
				)
				.map(({ name }) => name);
		});
		expect(started).toEqual(['Self-hosted preview']);
	});

	it('rehearses the self-hosted web against Convex Cloud only on dispatch', () => {
		const web = required(deploy.jobs.selfhost, 'selfhost');
		expect(
			(Object.keys(EVENTS) as EventName[]).filter(
				(event) => triggeredBy(deploy, event) && runs(web, event)
			)
		).toEqual(['a dispatch on main']);
	});

	it('gives the preview verdict only the evidence of the preview lanes', () => {
		const preview = glob(pattern(workflows.get(STAGE_WORKFLOW)?.jobs.reconcile));
		const evidence = required(
			rehearsal.jobs['selfhost-preview']?.steps?.find((step) =>
				step.uses?.startsWith('./.github/actions/e2e-run')
			)?.with?.evidence,
			'self-hosted evidence'
		);
		expect([artifact('e2e'), artifact(String(evidence))].map((name) => preview.test(name))).toEqual(
			[true, false]
		);
	});

	it('serves the rehearsal on a loopback name that passkeys accept', () => {
		for (const id of rehearsals) {
			const values = required(
				rehearsal.jobs[id]?.steps?.findLast((step) =>
					/DEPLOY_(PREVIEW_)?ORIGIN=/.test(step.run ?? '')
				)?.run,
				`${id} rehearsal values`
			);
			const origin = required(
				/DEPLOY_(?:PREVIEW_)?ORIGIN=([^"\s]+)/.exec(values)?.[1],
				`${id} origin`
			);
			expect(new URL(origin).hostname, id).toBe('localhost');
		}
	});
});

describe('self-hosted production variables', () => {
	const deploy = required(workflows.get('.github/workflows/deploy.yml'), 'deploy.yml');
	const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
	const documented = readFileSync(resolve(root, 'docs/deployment/self-hosted.md'), 'utf8')
		.split('## Variables')[1]
		?.split('\n## ')[0]
		?.split('\n')
		.flatMap((row) => {
			const match = /^\| `([A-Z_]+)`\s*\|[^|]*\|([^|]*)\|/.exec(row);
			return match
				? [{ name: match[1]!, secret: /^\s*(optional, )?secret\b/.test(match[2]!) }]
				: [];
		});
	const declared = Object.keys(
		(stage.on.workflow_call as { secrets: Record<string, unknown> }).secrets
	);
	const exported = required(
		stage.jobs.deploy?.steps?.find((step) => step.id === 'stage')?.env,
		'the stage step env'
	);
	const passed = required(deploy.jobs.production?.secrets, 'the production secrets');

	it('finds the documented variables (parser sanity check)', () => {
		expect(documented?.map(({ name }) => name)).toEqual(
			expect.arrayContaining(['CONVEX_SELF_HOSTED_URL', 'CONVEX_INSTANCE_SECRET'])
		);
	});

	it('passes every documented variable from the production environment to the stack', () => {
		for (const { name, secret } of documented ?? []) {
			const source = `\${{ ${secret ? 'secrets' : 'vars'}.${name} }}`;
			expect(exported[name], name).toBe(source);
			if (!secret) continue;
			expect(declared, name).toContain(name);
			expect(passed[name], name).toBe(source);
		}
	});
});

describe('production tip check', () => {
	const stage = required(workflows.get(STAGE_WORKFLOW), STAGE_WORKFLOW);
	const action = readAction();

	const callers = (input: string) =>
		jobs.flatMap(({ file, id, job }) =>
			calledWorkflow(job) === stage && job.with?.[input] !== undefined
				? [[`${file}#${id}`, job.with[input]]]
				: []
		);

	it('takes a tip ref only from the deploys of a push to main', () => {
		expect(callers('tip-ref')).toEqual([
			['.github/workflows/deploy.yml#production', 'refs/heads/main'],
			['.github/workflows/deploy.yml#staging', 'refs/heads/main']
		]);
	});

	it('compares with the live commits only for a promotion', () => {
		expect(callers('promotion')).toEqual([[`${PROMOTE_WORKFLOW}#production`, true]]);
		const value = stage.jobs.deploy?.steps?.find((step) => step.id === 'stage')?.env
			?.DEPLOY_PROMOTION;
		expect([true, false].map((promotion) => interpolate(value, { inputs: { promotion } }))).toEqual(
			['1', '']
		);
		expect(callers('compared').map(([caller]) => caller)).toEqual([
			`${PROMOTE_WORKFLOW}#production`
		]);
		const compared = stage.jobs.deploy?.steps?.find((step) => step.id === 'stage')?.env
			?.DEPLOY_COMPARED;
		expect(interpolate(compared, { inputs: { compared: `${HEAD} ${BASE}` } })).toBe(
			`${HEAD} ${BASE}`
		);
	});

	it('passes the tip ref to the deploy entry only from that input', () => {
		const settings = [
			...jobs.flatMap(({ file, id, job, workflow }) => [
				...[workflow, job].map((owner) => [`${file}#${id}`, owner.env?.DEPLOY_TIP_REF] as const),
				...(job.steps ?? []).map((step) => [`${file}#${id}`, step.env?.DEPLOY_TIP_REF] as const)
			]),
			...action.runs.steps.map((step) => [STAGE_ACTION, step.env?.DEPLOY_TIP_REF] as const)
		].filter(([, value]) => value !== undefined);
		expect(new Map(settings)).toEqual(
			new Map([[`${STAGE_WORKFLOW}#deploy`, '${{ inputs.tip-ref }}']])
		);
	});
});

describe('project without tests', () => {
	const { tree } = SETUP_LAYOUTS[4];
	const kept = trackedFiles(root).filter((path) => !inPathSets(tree, path, ['tests']));
	const present = (path: string) =>
		kept.some((file) => file === path || file.startsWith(`${path}/`));

	it('switches the stage E2E off through a file the tests set removes', () => {
		const marker = suiteMarker(readWorkflow(root, STAGE_WORKFLOW));
		expect(present(marker)).toBe(false);
		expect(present(STAGE_WORKFLOW)).toBe(true);
	});

	it('runs no job or step that needs a removed path', () => {
		expect(profileViolations(root, present)).toEqual([]);
	});

	it('validates nothing in a project without the stage workflow', () => {
		const absent = (path: string) => path !== STAGE_WORKFLOW && present(path);
		const empty = mkdtempSync(join(tmpdir(), 'no-stage-'));
		try {
			expect(profileViolations(empty, absent)).toEqual([]);
			expect(profileJobs(empty, absent)).toEqual([]);
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});

	it('deploys the stage without E2E and Lighthouse jobs', () => {
		expect(profileJobs(root, present)).toEqual(['deploy', 'verdict']);
		expect(profileJobs(root, () => true)).toEqual(
			expect.arrayContaining(['exclusive', 'public', 'reconcile', 'lighthouse'])
		);
	});
});
