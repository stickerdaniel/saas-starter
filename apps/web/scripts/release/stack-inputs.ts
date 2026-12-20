import { CLOUDFLARE_BUILDS, type CloudflareBuild } from '../build-target';
import { workerRoutes } from '../sync-locales';
import { parseGateArgs } from './cli';
import {
	buildMap,
	runtimeBindings,
	STAGE_RUNTIMES,
	type StageEnvInput,
	type StageRuntime
} from './deploy-env';
import { DeploymentError } from './execution';
import { resolveDeploymentSiteOrigin } from './origin';

function required(values: Record<string, string | boolean | undefined>, name: string): string {
	const value = values[name];
	if (typeof value !== 'string' || value === '')
		throw new DeploymentError('configuration', `--${name} is required.`);
	return value;
}

function cloudflareBuild(value: string): CloudflareBuild {
	const build = CLOUDFLARE_BUILDS.find((candidate) => candidate === value);
	if (!build) throw new DeploymentError('configuration', '--build must be production or preview.');
	return build;
}

function stageRuntime(value: string | boolean | undefined): StageRuntime {
	if (value === undefined) return 'worker';
	const runtime = STAGE_RUNTIMES.find((candidate) => candidate === value);
	if (!runtime) throw new DeploymentError('configuration', '--runtime must be worker or node.');
	return runtime;
}

function stageKind(value: string): 'production' | 'preview' {
	if (value !== 'production' && value !== 'preview')
		throw new DeploymentError('configuration', '--kind must be production or preview.');
	return value;
}

function stageInput(args: readonly string[]): StageEnvInput {
	const values = parseGateArgs(args, {
		runtime: { type: 'string' },
		build: { type: 'string' },
		origin: { type: 'string' },
		'convex-url': { type: 'string' },
		'convex-site-url': { type: 'string' },
		sha: { type: 'string' }
	});
	const convexUrl = values['convex-url'];
	const convexSiteUrl = values['convex-site-url'];
	if (!convexUrl !== !convexSiteUrl)
		throw new DeploymentError('configuration', 'Pass --convex-url and --convex-site-url together.');
	return {
		runtime: stageRuntime(values.runtime),
		build: cloudflareBuild(required(values, 'build')),
		origin: required(values, 'origin'),
		sha: required(values, 'sha'),
		...(convexUrl && convexSiteUrl && { convex: { url: convexUrl, siteUrl: convexSiteUrl } })
	};
}

export function stackInput(args: readonly string[], env: NodeJS.ProcessEnv): unknown {
	const [command, ...rest] = args;
	switch (command) {
		case 'origin': {
			const values = parseGateArgs(rest, {
				kind: { type: 'string' },
				'platform-url': { type: 'string' }
			});
			return resolveDeploymentSiteOrigin(
				{
					isPreview: stageKind(required(values, 'kind')) === 'preview',
					siteUrl: required(values, 'platform-url')
				},
				env
			);
		}
		case 'build':
			return buildMap(stageInput(rest), env);
		case 'runtime':
			return runtimeBindings(stageInput(rest), env);
		case 'routes':
			return workerRoutes;
		default:
			throw new DeploymentError('configuration', 'Pass one of origin, build, runtime and routes.');
	}
}

if (import.meta.main) {
	try {
		process.stdout.write(JSON.stringify(stackInput(process.argv.slice(2), process.env)));
	} catch (error) {
		console.error(
			error instanceof DeploymentError ? `[${error.code}] ${error.message}` : String(error)
		);
		process.exitCode = 1;
	}
}
