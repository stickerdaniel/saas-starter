import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { appOrigin, REPO_ROOT } from './app.ts';
import { stackEnv } from './credentials.ts';
import {
	engineHas,
	guardInfrastructure,
	requirePreviewHost,
	type EngineHas
} from './infra-revision.ts';
import { stackInputEnv } from './inputs.ts';
import { claimSlot, engineObjects, type HostObject } from './preview-host.ts';
import { runKey } from './run-key.ts';
import { resolveStage, type ResolveOrigin } from './stage.ts';

export const INFRA_ROOT = import.meta.dirname;

export const ENTRY_ENV = { DO_NOT_TRACK: '1', CI: 'true', VERCEL: '' } as const;

export const ALCHEMY_CLI = [process.execPath, path.join(INFRA_ROOT, 'node_modules/.bin/alchemy')];

export const DEFAULT_JOB_TIMEOUT_MINUTES = 60;

export interface PullRequestState {
	readonly open: boolean;
	readonly headSha: string;
}

export interface EntryDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly now: () => number;
	readonly checkedOutSha: () => string;
	readonly pullRequest: (number: number) => Promise<PullRequestState>;
	readonly remoteTip: (ref: string) => Promise<string>;
	readonly engineHas: EngineHas;
	readonly engineObjects: (endpoint: string) => readonly HostObject[];
	readonly onDeployAttempt?: (slot: string | undefined) => void;
	readonly onRefusal?: () => void;
	readonly run: (
		command: readonly string[],
		options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }
	) => Promise<number>;
	readonly log: (line: string) => void;
}

function entryArgs(args: readonly string[]) {
	const { values } = parseArgs({
		args: [...args],
		options: { stage: { type: 'string' }, adopt: { type: 'boolean', default: false } },
		strict: true,
		allowPositionals: false
	});
	if (!values.stage) throw new Error('--stage is required.');
	return { stage: values.stage, adopt: values.adopt };
}

function jobTimeoutMinutes(env: NodeJS.ProcessEnv): number {
	const value = env.DEPLOY_JOB_TIMEOUT_MINUTES;
	return value ? Number(value) : DEFAULT_JOB_TIMEOUT_MINUTES;
}

function attemptId(env: NodeJS.ProcessEnv, startedAt: number): string {
	return env.GITHUB_RUN_ID
		? `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? '1'}`
		: `local-${startedAt}`;
}

export async function deploy(
	args: readonly string[],
	deps: EntryDeps,
	resolveOrigin: ResolveOrigin = appOrigin
): Promise<number> {
	const { stage: name, adopt } = entryArgs(args);
	const stage = resolveStage(name, deps.env, resolveOrigin);
	const sha = deps.checkedOutSha();
	if (stage.pullRequest !== null) {
		const pullRequest = await deps.pullRequest(stage.pullRequest);
		if (!pullRequest.open || pullRequest.headSha !== sha) {
			deps.log(
				pullRequest.open
					? `Pull request ${stage.pullRequest} moved to ${pullRequest.headSha}; ${sha} stays undeployed.`
					: `Pull request ${stage.pullRequest} is closed; nothing deployed.`
			);
			return 0;
		}
	}
	const tipRef = deps.env.DEPLOY_TIP_REF;
	if (tipRef) {
		const tip = await deps.remoteTip(tipRef);
		if (tip !== sha) {
			deps.log(`${tipRef} moved to ${tip}; ${sha} stays undeployed.`);
			return 0;
		}
	}
	guardInfrastructure(stage, deps.env, deps.engineHas);
	requirePreviewHost(stage, deps.engineHas);
	const claim = claimSlot(stage, deps.engineObjects);
	if ('refusal' in claim) {
		deps.log(claim.refusal);
		deps.onRefusal?.();
		return 0;
	}
	const env = {
		...deps.env,
		...ENTRY_ENV,
		...(claim.slot && { DEPLOY_PREVIEW_SLOT: claim.slot })
	};
	const startedAt = deps.now();
	const key = runKey({
		id: attemptId(deps.env, startedAt),
		startedAt,
		jobTimeoutMinutes: jobTimeoutMinutes(deps.env)
	});
	deps.onDeployAttempt?.(claim.slot);
	return deps.run(
		[...ALCHEMY_CLI, 'deploy', '--stage', stage.name, '--yes', ...(adopt ? ['--adopt'] : [])],
		{ cwd: INFRA_ROOT, env: { ...env, ...stackEnv(), ...stackInputEnv({ sha, runKey: key }) } }
	);
}

async function githubGet(env: NodeJS.ProcessEnv, route: string, subject: string) {
	const repository = env.GITHUB_REPOSITORY;
	const token = env.GITHUB_TOKEN || env.GH_TOKEN;
	if (!repository || !token)
		throw new Error(`Reading ${subject} needs GITHUB_REPOSITORY and GITHUB_TOKEN.`);
	const response = await fetch(`https://api.github.com/repos/${repository}/${route}`, {
		headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` }
	});
	if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${subject}.`);
	return response.json();
}

async function githubPullRequest(env: NodeJS.ProcessEnv, number: number) {
	const body = (await githubGet(env, `pulls/${number}`, `pull request ${number}`)) as {
		state: string;
		head: { sha: string };
	};
	return { open: body.state === 'open', headSha: body.head.sha };
}

async function githubTip(env: NodeJS.ProcessEnv, ref: string) {
	const body = (await githubGet(env, `git/ref/${ref.replace(/^refs\//, '')}`, ref)) as {
		object: { sha: string };
	};
	return body.object.sha;
}

export const processDeps = (env: NodeJS.ProcessEnv): EntryDeps => ({
	env,
	now: Date.now,
	checkedOutSha: () =>
		execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
	pullRequest: (number) => githubPullRequest(env, number),
	remoteTip: (ref) => githubTip(env, ref),
	engineHas,
	engineObjects,
	onDeployAttempt: (slot) => {
		if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'attempted=true\n');
		if (env.GITHUB_ENV && slot) appendFileSync(env.GITHUB_ENV, `DEPLOY_PREVIEW_SLOT=${slot}\n`);
	},
	onRefusal: () => {
		if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'refused=true\n');
	},
	run: async (command, options) =>
		Bun.spawn([...command], { ...options, stdio: ['inherit', 'inherit', 'inherit'] }).exited,
	log: (line) => console.log(line)
});

if (import.meta.main) {
	process.exitCode = await deploy(process.argv.slice(2), processDeps(process.env)).catch(
		(error: unknown) => {
			console.error(error instanceof Error ? error.message : String(error));
			return 1;
		}
	);
}
