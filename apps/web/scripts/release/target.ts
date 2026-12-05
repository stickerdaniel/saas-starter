import { fileURLToPath } from 'node:url';
import { DeploymentError, type DeploymentExecution } from './execution';

export const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export type HostedDeployment =
	| { readonly kind: 'production' }
	| { readonly kind: 'named'; readonly name: string }
	| { readonly kind: 'keyed' };

export type ConvexTarget =
	| {
			readonly kind: 'hosted';
			readonly deployKey: string | null;
			readonly deployment: HostedDeployment;
	  }
	| { readonly kind: 'selfHosted'; readonly url: string; readonly adminKey: string };

export interface ConvexCli {
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly selector: readonly string[];
}

function hostedSelector(deployment: HostedDeployment): readonly string[] {
	switch (deployment.kind) {
		case 'production':
			return ['--prod'];
		case 'named':
			return ['--deployment-name', deployment.name];
		case 'keyed':
			return [];
	}
}

export function convexCli(target: ConvexTarget): ConvexCli {
	switch (target.kind) {
		case 'hosted':
			return {
				env: target.deployKey === null ? {} : { CONVEX_DEPLOY_KEY: target.deployKey },
				selector: hostedSelector(target.deployment)
			};
		case 'selfHosted':
			return {
				env: {
					CONVEX_DEPLOY_KEY: '',
					CONVEX_DEPLOYMENT_TOKEN: '',
					CONVEX_DEPLOYMENT: '',
					CONVEX_SELF_HOSTED_URL: target.url,
					CONVEX_SELF_HOSTED_ADMIN_KEY: target.adminKey
				},
				selector: []
			};
	}
}

export function hostedTarget(env: NodeJS.ProcessEnv, deployment: HostedDeployment): ConvexTarget {
	const deployKey = env.CONVEX_DEPLOY_KEY || null;
	if (deployment.kind === 'keyed' && !deployKey)
		throw new DeploymentError(
			'configuration',
			'--key-deployment needs CONVEX_DEPLOY_KEY to name the deployment.'
		);
	return { kind: 'hosted', deployKey, deployment };
}

export function deployedTarget(env: NodeJS.ProcessEnv, name: string | null): ConvexTarget {
	if (!name)
		throw new DeploymentError(
			'configuration',
			'Every gate after the push requires the deployed Convex target.'
		);
	return hostedTarget(env, { kind: 'named', name });
}

export function selectedDeployment(
	production: boolean,
	name: string | undefined,
	keyed = false
): HostedDeployment | null {
	if ([production, !!name, keyed].filter(Boolean).length > 1)
		throw new DeploymentError(
			'configuration',
			'Pass one of --prod, --deployment-name and --key-deployment.'
		);
	if (production) return { kind: 'production' };
	if (name) return { kind: 'named', name };
	return keyed ? { kind: 'keyed' } : null;
}

export function selfHostedTarget(env: NodeJS.ProcessEnv): ConvexTarget | null {
	const url = env.CONVEX_SELF_HOSTED_URL;
	const adminKey = env.CONVEX_SELF_HOSTED_ADMIN_KEY;
	if (!url && !adminKey) return null;
	if (!url || !adminKey)
		throw new DeploymentError(
			'configuration',
			'A self-hosted target needs both CONVEX_SELF_HOSTED_URL and CONVEX_SELF_HOSTED_ADMIN_KEY.'
		);
	return { kind: 'selfHosted', url, adminKey };
}

export function targetFromEnvironment(
	env: NodeJS.ProcessEnv,
	deployment: HostedDeployment | null
): ConvexTarget {
	const selfHosted = selfHostedTarget(env);
	if (selfHosted && deployment)
		throw new DeploymentError(
			'configuration',
			'Pass --prod, --deployment-name or --key-deployment only without CONVEX_SELF_HOSTED_URL and CONVEX_SELF_HOSTED_ADMIN_KEY.'
		);
	if (selfHosted) return selfHosted;
	if (!deployment)
		throw new DeploymentError(
			'configuration',
			'A hosted target needs --prod, --deployment-name or --key-deployment.'
		);
	return hostedTarget(env, deployment);
}

export function onTarget(
	execution: DeploymentExecution,
	target: ConvexTarget
): DeploymentExecution {
	const { env } = convexCli(target);
	return {
		...execution,
		run: (spec) => execution.run({ ...spec, cwd: WEB_ROOT, env: { ...env, ...spec.env } }),
		retry: (spec, retry) =>
			execution.retry({ ...spec, cwd: WEB_ROOT, env: { ...env, ...spec.env } }, retry)
	};
}
