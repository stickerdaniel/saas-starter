import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runsWhen, type ExpressionContexts } from './github-expression';

export const DEPLOY_WORKFLOWS = [
	'.github/workflows/deploy.yml',
	'.github/workflows/deploy-stage.yml'
];
export const STAGE_WORKFLOW = '.github/workflows/deploy-stage.yml';

export interface Step {
	readonly name?: string;
	readonly id?: string;
	readonly if?: unknown;
	readonly uses?: string;
	readonly run?: string;
	readonly 'continue-on-error'?: unknown;
	readonly with?: Readonly<Record<string, unknown>>;
	readonly env?: Readonly<Record<string, unknown>>;
	readonly 'working-directory'?: string;
}

export interface Job {
	readonly name?: string;
	readonly if?: unknown;
	readonly uses?: string;
	readonly with?: Readonly<Record<string, unknown>>;
	readonly secrets?: Readonly<Record<string, unknown>>;
	readonly needs?: string | readonly string[];
	readonly environment?: string | { readonly name: string };
	readonly permissions?: Readonly<Record<string, string>> | string;
	readonly concurrency?: Readonly<Record<string, unknown>>;
	readonly env?: Readonly<Record<string, unknown>>;
	readonly strategy?: Readonly<Record<string, unknown>>;
	readonly steps?: readonly Step[];
}

export interface Workflow {
	readonly name: string;
	readonly on: Readonly<Record<string, unknown>>;
	readonly permissions?: Job['permissions'];
	readonly concurrency?: unknown;
	readonly env?: Readonly<Record<string, unknown>>;
	readonly jobs: Readonly<Record<string, Job>>;
}

export const readWorkflow = (root: string, file: string) =>
	parseYaml(readFileSync(join(root, file), 'utf8')) as Workflow;

const REPOSITORY_PATH = /(?:\.\/)?((?:\.github|apps|packages|infra|scripts)\/[\w.@/-]*[\w@-])/g;

export function referencedPaths(value: unknown): string[] {
	const text = typeof value === 'string' ? value.replace(/hashFiles\([^)]*\)/g, '') : '';
	return [...text.matchAll(REPOSITORY_PATH)].map((match) => match[1]!);
}

const stepPaths = (step: Step) =>
	[step.run, step.uses, step['working-directory']].flatMap(referencedPaths);

const SUITE = /hashFiles\('([^']+)'\)/;

export function suiteMarker(workflow: Workflow): string {
	const profile = workflow.jobs.deploy?.steps?.find((step) => step.id === 'profile');
	const marker = SUITE.exec(String(profile?.env?.SUITE ?? ''))?.[1];
	if (!marker) throw new Error(`${STAGE_WORKFLOW} selects no test profile.`);
	return marker;
}

const PROFILE_OFF: ExpressionContexts = {
	inputs: {
		stage: 'pr-1',
		e2e: true,
		audit: 'report',
		destroy: false,
		environment: 'preview',
		sha: '',
		'base-sha': ''
	},
	needs: {
		deploy: {
			result: 'success',
			outputs: { e2e: 'false', audit: '', attempted: 'true', count: '1' }
		}
	},
	steps: {
		profile: { outputs: { e2e: 'false', deploy: 'true' } },
		deploy: { outputs: { attempted: 'true' }, outcome: 'success' },
		probe: { outputs: {}, outcome: 'success' }
	}
};

const OUTCOMES = [
	{ success: true, failure: false, cancelled: false },
	{ success: false, failure: true, cancelled: false }
];

const mayRun = (condition: unknown) =>
	OUTCOMES.some((status) => runsWhen(condition, PROFILE_OFF, status));

const stageWorkflow = (root: string, present: (path: string) => boolean) =>
	present(STAGE_WORKFLOW) ? readWorkflow(root, STAGE_WORKFLOW) : undefined;

export function profileJobs(root: string, present: (path: string) => boolean): string[] {
	const workflow = stageWorkflow(root, present);
	if (!workflow) return [];
	return Object.entries(workflow.jobs)
		.filter(([, job]) => present(suiteMarker(workflow)) || mayRun(job.if))
		.map(([id]) => id);
}

export function profileViolations(root: string, present: (path: string) => boolean): string[] {
	const workflow = stageWorkflow(root, present);
	if (!workflow || present(suiteMarker(workflow))) return [];
	return Object.entries(workflow.jobs).flatMap(([id, job]) =>
		mayRun(job.if)
			? (job.steps ?? []).flatMap((step) =>
					mayRun(step.if)
						? stepPaths(step)
								.filter((path) => !present(path))
								.map((path) => `${id} / ${step.name ?? step.uses}: ${path}`)
						: []
				)
			: []
	);
}
