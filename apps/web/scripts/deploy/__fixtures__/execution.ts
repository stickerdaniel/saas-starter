import { vi } from 'vitest';
import type { CommandRunnerDependencies, SpawnRequest } from '../../process/command-runner';
import {
	RequestStatusError,
	type DeploymentExecution,
	type ExecutionControls
} from '../../release/execution';
import {
	commandHarness,
	defaultReply,
	previewEnv,
	productionEnv,
	type Reply
} from '../../release/__fixtures__/execution';
import { checkPreviewEnv } from '../../release/convex-env';
import { deployedTarget } from '../../release/target';
import type { PlatformContext } from '../platform';
import type { Preview, PreviewPushState } from '../prune-previews';
import { setPreviewEnv, type ConvexDeployment } from '../steps';

export {
	cliRequest,
	COMMIT,
	commandLabel,
	defaultReply,
	GENERATION,
	PREVIEW_DEPLOY_KEY,
	previewEnv,
	productionEnv,
	settledChild,
	SITE,
	type Reply
} from '../../release/__fixtures__/execution';

export const NOW = 1_700_000_000_000;
export const quotaEnv = {
	...previewEnv,
	CONVEX_MANAGEMENT_TOKEN: 'management-secret',
	CONVEX_PROJECT_ID: 'project'
};
export const quotaFailure = { exitCode: 1, stderr: '\x1b[31mDeploymentQuotaReached\x1b[0m' };

/** The preview environment work around the push: the setters, then the gate checks. */
export async function setupPreviewEnv(
	deployment: ConvexDeployment,
	platform: PlatformContext,
	execution: DeploymentExecution
): Promise<void> {
	const siteUrl = await setPreviewEnv(deployment, platform, execution);
	await checkPreviewEnv(deployedTarget(execution.env, deployment.name), siteUrl, execution);
}

/** Every process is injected. Unexpected HTTP is also rejected by each test's setup. */
export function harness(
	env: NodeJS.ProcessEnv = productionEnv,
	respond: (request: SpawnRequest) => Reply = defaultReply,
	controls: ExecutionControls = {},
	runner: Partial<CommandRunnerDependencies> = {}
) {
	const { execution, events, spawn, sleep } = commandHarness(env, respond, controls, runner);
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
