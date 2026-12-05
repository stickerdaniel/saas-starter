import { prepareAiChatHistory } from './ai-history';
import { parseGateArgs, runGate } from './cli';
import { checkPreviewEnv } from './convex-env';
import { checkAborted, type DeploymentExecution } from './execution';
import { selectedDeployment, targetFromEnvironment, type ConvexTarget } from './target';

export interface AfterPushOptions {
	readonly target: ConvexTarget;
	readonly previewSiteUrl: string | null;
}

export async function afterPush(
	execution: DeploymentExecution,
	options: AfterPushOptions
): Promise<void> {
	checkAborted(execution.signal);
	if (options.previewSiteUrl !== null)
		await checkPreviewEnv(options.target, options.previewSiteUrl, execution);
	await prepareAiChatHistory(options.target, execution);
	checkAborted(execution.signal);
}

export function afterPushOptions(
	args: readonly string[],
	env: NodeJS.ProcessEnv
): AfterPushOptions {
	const values = parseGateArgs(args, {
		prod: { type: 'boolean', default: false },
		'deployment-name': { type: 'string' },
		'preview-site-url': { type: 'string' }
	});
	return {
		target: targetFromEnvironment(env, selectedDeployment(values.prod, values['deployment-name'])),
		previewSiteUrl: values['preview-site-url'] ?? null
	};
}

if (import.meta.main) {
	await runGate((execution) =>
		afterPush(execution, afterPushOptions(process.argv.slice(2), execution.env))
	);
}
