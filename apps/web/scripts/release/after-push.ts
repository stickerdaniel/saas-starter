import { parseGateArgs, runGate } from './cli';
import { checkManagedEnv, checkPreviewEnv, type ManagedConvexEnv } from './convex-env';
import { checkAborted, DeploymentError, runStage, type DeploymentExecution } from './execution';
import {
	prepareAiChatHistory,
	prepareOrganizations,
	prepareSupportSearchText,
	prepareVisitorSessions
} from './migrations';
import { selectedDeployment, targetFromEnvironment, type ConvexTarget } from './target';

export interface AfterPushOptions {
	readonly target: ConvexTarget;
	readonly previewSiteUrl: string | null;
	readonly requireSeed?: boolean;
	readonly managed?: ManagedConvexEnv;
}

export async function afterPush(
	execution: DeploymentExecution,
	options: AfterPushOptions
): Promise<void> {
	checkAborted(execution.signal);
	const { target, previewSiteUrl, managed } = options;
	if (previewSiteUrl !== null)
		await runStage('preview environment check', () =>
			checkPreviewEnv(target, previewSiteUrl, execution, options.requireSeed)
		);
	if (managed)
		await runStage('managed environment check', () => checkManagedEnv(target, managed, execution));
	await runStage('AI history migration', () => prepareAiChatHistory(target, execution));
	await runStage('organization migration', () => prepareOrganizations(target, execution));
	await runStage('visitor session migration', () => prepareVisitorSessions(target, execution));
	await runStage('support search text migration', () =>
		prepareSupportSearchText(target, execution)
	);
	checkAborted(execution.signal);
}

export function afterPushOptions(
	args: readonly string[],
	env: NodeJS.ProcessEnv
): AfterPushOptions {
	const values = parseGateArgs(args, {
		prod: { type: 'boolean', default: false },
		'deployment-name': { type: 'string' },
		'key-deployment': { type: 'boolean', default: false },
		'preview-site-url': { type: 'string' },
		'require-seed': { type: 'boolean', default: false },
		'managed-site-url': { type: 'string' }
	});
	const previewSiteUrl = values['preview-site-url'] ?? null;
	const managedSiteUrl = values['managed-site-url'];
	if (previewSiteUrl !== null && managedSiteUrl)
		throw new DeploymentError(
			'configuration',
			'Pass --preview-site-url or --managed-site-url, not both.'
		);
	if (values['require-seed'] && previewSiteUrl === null)
		throw new DeploymentError(
			'configuration',
			'--require-seed applies only with --preview-site-url.'
		);
	return {
		target: targetFromEnvironment(
			env,
			selectedDeployment(values.prod, values['deployment-name'], values['key-deployment'])
		),
		previewSiteUrl,
		requireSeed: values['require-seed'],
		...(managedSiteUrl && {
			managed: { SITE_URL: managedSiteUrl, CAPABILITY_PROFILE: 'production' }
		})
	};
}

if (import.meta.main) {
	await runGate('after push', (execution) =>
		afterPush(execution, afterPushOptions(process.argv.slice(2), execution.env))
	);
}
