import { vi } from 'vitest';
import type {
	CommandRunnerDependencies,
	SpawnedCommand,
	SpawnRequest
} from '../../process/command-runner';
import { getRequiredVarNames } from '../../validate-convex-env';
import { createDeploymentExecution, type ExecutionControls } from '../execution';
import { RequestStatusError } from '../execution';
import type { Preview, PreviewPushState } from '../prune-previews';

export const SITE = 'https://preview.example.test';
export const COMMIT = 'a'.repeat(40);
export const PREVIEW_DEPLOY_KEY = 'preview:team:project|preview-token';
/** The generation of a `previewEnv` build. */
export const GENERATION = `${COMMIT} ${SITE}`;
export const NOW = 1_700_000_000_000;
export const productionEnv = {
	WORKERS_CI: '1',
	WORKERS_CI_BRANCH: 'main',
	SITE_URL: 'https://production.example.test',
	TOLGEE_API_KEY: 'tolgee-secret'
};
export const previewEnv = {
	VERCEL: '1',
	VERCEL_ENV: 'preview',
	VERCEL_URL: 'preview.example.test',
	VERCEL_GIT_COMMIT_REF: 'current',
	VERCEL_GIT_COMMIT_SHA: COMMIT,
	CONVEX_PREVIEW_DEPLOY_KEY: PREVIEW_DEPLOY_KEY,
	TOLGEE_API_KEY: 'tolgee-secret'
};
export const quotaEnv = {
	...previewEnv,
	CONVEX_MANAGEMENT_TOKEN: 'management-secret',
	CONVEX_PROJECT_ID: 'project'
};
export const quotaFailure = { exitCode: 1, stderr: '\x1b[31mDeploymentQuotaReached\x1b[0m' };

export interface Reply {
	exitCode?: number;
	signal?: NodeJS.Signals;
	stdout?: string;
	stderr?: string;
}

export function commandLabel(request: SpawnRequest): string {
	return [request.command, ...request.args].join(' ');
}

/** Replies read the Convex CLI's own argv, so `bun x convex …` arrives like `bunx convex …`. */
export function cliRequest(request: SpawnRequest): SpawnRequest {
	return request.command === 'bun' && request.args[0] === 'x'
		? { ...request, args: request.args.slice(1) }
		: request;
}

export function defaultReply(spawned: SpawnRequest): Reply {
	const request = cliRequest(spawned);
	if (request.args.some((arg) => arg.startsWith('aiChat/activityMigration:'))) {
		return { stdout: JSON.stringify({ version: 1, status: 'complete', processed: 0 }) };
	}
	if (request.args[0] === 'convex' && request.args[1] === 'deploy') {
		return {
			stderr: '✔ Deployed Convex functions to https://preview-backend.eu-west-1.convex.cloud\n'
		};
	}
	if (request.args[0] === 'convex' && request.args[1] === 'dashboard') {
		const identifier = request.args.at(-1);
		return {
			exitCode: 1,
			stderr: `✖ Error fetching POST  https://api.convex.dev/api/deployment/authorize_preview 404 Not Found: PreviewNotFound: Preview deployment ${identifier} not found: https://api.convex.dev/api/deployment/authorize_preview\n`
		};
	}
	if (request.args[0] === 'convex' && request.args.includes('PREVIEW_GENERATION')) {
		return { stdout: `${GENERATION}\n` };
	}
	if (request.args[0] === 'convex' && request.args.includes('list')) {
		const values: Record<string, string> = {
			SITE_URL: SITE,
			AUTH_EMAIL: 'noreply@example.com',
			EMAIL_ASSET_URL: 'https://assets.example.com'
		};
		const profile =
			request.args.includes('--deployment-name') || request.args.includes('--preview-name')
				? 'preview'
				: 'production';
		return {
			stdout: [
				...getRequiredVarNames().map((name) => `${name}=${values[name] ?? 'runtime-secret'}`),
				`CAPABILITY_PROFILE=${profile}`,
				'RESEND_API_KEY=resend-key',
				'AUTH_EMAIL=noreply@example.com',
				'EMAIL_ASSET_URL=https://assets.example.com',
				'AUTUMN_SECRET_KEY=autumn-key',
				'OPENROUTER_API_KEY=openrouter-key'
			].join('\n')
		};
	}
	if (request.command === 'git') return { stdout: `${COMMIT}\trefs/heads/current\n` };
	return {};
}

export function settledChild(reply: Reply = {}): SpawnedCommand {
	const stream = async function* (text: string) {
		yield text;
	};
	return {
		stdout: stream(reply.stdout ?? ''),
		stderr: stream(reply.stderr ?? ''),
		exited: Promise.resolve(
			reply.signal
				? { exitCode: null, signal: reply.signal }
				: { exitCode: reply.exitCode ?? 0, signal: null }
		),
		kill: vi.fn(() => true),
		release: vi.fn()
	};
}

/** Every process is injected. Unexpected HTTP is also rejected by each test's setup. */
export function harness(
	env: NodeJS.ProcessEnv = productionEnv,
	respond: (request: SpawnRequest) => Reply = defaultReply,
	controls: ExecutionControls = {},
	runner: Partial<CommandRunnerDependencies> = {}
) {
	const events: string[] = [];
	const spawn = vi.fn((request: SpawnRequest) => {
		events.push(commandLabel(request));
		return settledChild(respond(cliRequest(request)));
	});
	const sleep = vi.fn(async (ms: number) => {
		events.push(`wait:${ms}`);
	});
	const execution = createDeploymentExecution({
		env,
		...controls,
		runner: { spawn, sleep, ...runner }
	});
	const writeConfig = vi.fn(() => {
		events.push('config');
	});
	let previews: Preview[] = [
		{
			name: 'old-1',
			previewIdentifier: 'closed-1',
			createTime: NOW - 900_000,
			expiresAt: null,
			deploymentType: 'preview'
		},
		{
			name: 'old-2',
			previewIdentifier: 'closed-2',
			createTime: NOW - 800_000,
			expiresAt: null,
			deploymentType: 'preview'
		},
		{
			name: 'old-3',
			previewIdentifier: 'closed-3',
			createTime: NOW - 700_000,
			expiresAt: null,
			deploymentType: 'preview'
		},
		{
			name: 'preview-backend',
			previewIdentifier: 'current',
			createTime: NOW - 1000,
			expiresAt: null,
			deploymentType: 'preview'
		}
	];
	const list = vi.fn(async () => {
		events.push('list-previews');
		return previews;
	});
	const remove = vi.fn(async (_token: string, name: string) => {
		events.push(`delete:${name}`);
		if (!previews.some((preview) => preview.name === name)) throw new RequestStatusError(404);
		previews = previews.filter((preview) => preview.name !== name);
	});
	const read = vi.fn(async (_token: string, name: string): Promise<PreviewPushState | null> =>
		previews.some((preview) => preview.name === name) ? { pushed: true } : null
	);
	const confectPreflight = vi.fn(async () => {
		events.push('codegen');
		return { added: [], changed: [], removed: [] };
	});
	const options = {
		writeConfig,
		confectPreflight,
		recovery: { management: { list, remove, read }, now: () => NOW }
	};
	return {
		execution,
		events,
		spawn,
		sleep,
		writeConfig,
		confectPreflight,
		list,
		remove,
		read,
		options
	};
}
