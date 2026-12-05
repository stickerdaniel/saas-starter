import { fileURLToPath } from 'node:url';
import { DeploymentError, type DeploymentExecution } from './execution';

export const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export type HostedDeployment =
	{ readonly kind: 'production' } | { readonly kind: 'named'; readonly name: string };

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

export function convexCli(target: ConvexTarget): ConvexCli {
	switch (target.kind) {
		case 'hosted':
			return {
				env: target.deployKey === null ? {} : { CONVEX_DEPLOY_KEY: target.deployKey },
				selector:
					target.deployment.kind === 'production'
						? ['--prod']
						: ['--deployment-name', target.deployment.name]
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
	return { kind: 'hosted', deployKey: env.CONVEX_DEPLOY_KEY || null, deployment };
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
	name: string | undefined
): HostedDeployment | null {
	if (production && name)
		throw new DeploymentError('configuration', 'Pass --prod or --deployment-name, not both.');
	return production ? { kind: 'production' } : name ? { kind: 'named', name } : null;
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
			'Pass --prod or --deployment-name only without CONVEX_SELF_HOSTED_URL and CONVEX_SELF_HOSTED_ADMIN_KEY.'
		);
	if (selfHosted) return selfHosted;
	if (!deployment)
		throw new DeploymentError(
			'configuration',
			'A hosted target needs --prod or --deployment-name.'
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
