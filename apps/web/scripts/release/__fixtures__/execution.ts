import { vi } from 'vitest';
import type {
	CommandRunnerDependencies,
	SpawnedCommand,
	SpawnRequest
} from '../../process/command-runner';
import { getRequiredVarNames } from '../../validate-convex-env';
import { createDeploymentExecution, type ExecutionControls } from '../execution';

const SITE = 'https://preview.example.test';
const productionEnv = {
	SITE_URL: 'https://production.example.test',
	TOLGEE_API_KEY: 'tolgee-secret'
};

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
	if (
		request.args.some(
			(arg) =>
				arg.startsWith('aiChat/activityMigration:') ||
				arg.startsWith('organizations/provisioningMigration:') ||
				arg.startsWith('visitors/sessionDataMigration:') ||
				arg.startsWith('support/searchTextMigration:')
		)
	) {
		return { stdout: JSON.stringify({ version: 1, status: 'complete', processed: 0 }) };
	}
	if (request.args[0] === 'varlock' && request.args[1] === 'load') {
		const config = request.args.includes('--filter')
			? { CONVEX_DEPLOY_KEY: {} }
			: { PUBLIC_CONVEX_URL: {} };
		return { stdout: JSON.stringify({ config }) };
	}
	if (request.args[0] === 'convex' && request.args[1] === 'deploy') {
		return {
			stderr: '✔ Deployed Convex functions to https://preview-backend.eu-west-1.convex.cloud\n'
		};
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

/** Every process is injected; each spawn is recorded as an event. */
export function commandHarness(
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
	return { execution, events, spawn, sleep };
}
