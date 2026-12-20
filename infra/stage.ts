import { backendInput, type BackendInput, webInput } from './inputs.ts';
import { type Hosting, PRODUCT, type Product } from './product.ts';

export type Build = 'production' | 'preview';

export type ConvexDeployment =
	| { readonly type: 'prod'; readonly reference?: string }
	| { readonly type: 'preview'; readonly reference: string };

export type WebTarget =
	| { readonly kind: 'cloudflare'; readonly workerName: string; readonly platformUrl: string }
	| { readonly kind: 'docker'; readonly endpoint: string; readonly image: string | undefined };

export type BackendTarget =
	| {
			readonly kind: 'cloud';
			readonly projectId: number;
			readonly deployment: ConvexDeployment;
	  }
	| Extract<BackendInput, { readonly kind: 'selfHosted' }>;

export type CloudflareWeb = Extract<WebTarget, { readonly kind: 'cloudflare' }>;
export type DockerWeb = Extract<WebTarget, { readonly kind: 'docker' }>;
export type CloudBackend = Extract<BackendTarget, { readonly kind: 'cloud' }>;

export interface Stage {
	readonly name: string;
	readonly kind: 'production' | 'preview';
	readonly build: Build;
	readonly pullRequest: number | null;
	readonly web: WebTarget;
	readonly backend: BackendTarget;
	readonly origin: string;
	readonly retain: boolean;
	readonly outputTail: number | undefined;
}

export type ResolveOrigin = (kind: Stage['kind'], platformUrl: string) => string;

const PULL_REQUEST = /^pr-([1-9]\d*)$/;

const REHEARSALS: Readonly<Record<string, Hosting & { readonly build: Build }>> = {
	selfhost: { web: 'docker', backend: 'selfHosted', build: 'preview' },
	'selfhost-external': { web: 'docker', backend: 'selfHosted', build: 'production' },
	'selfhost-web': { web: 'docker', backend: 'cloud', build: 'preview' }
};

interface Decided {
	readonly kind: Stage['kind'];
	readonly build: Build;
	readonly pullRequest: number | null;
	readonly hosting: Hosting;
}

function decide(name: string, product: Product): Decided {
	const production = { kind: 'production', build: 'production', pullRequest: null } as const;
	const preview = { kind: 'preview', pullRequest: null, hosting: product.hosting.preview } as const;
	if (name === 'prod' || product.stages.includes(name))
		return { ...production, hosting: product.hosting.production };
	const rehearsal = REHEARSALS[name];
	if (rehearsal) {
		const { build, ...hosting } = rehearsal;
		return { kind: 'preview', build, pullRequest: null, hosting };
	}
	if (name === 'shape') return { ...preview, build: 'production' };
	if (name === 'shadow') return { ...preview, build: 'preview' };
	const pullRequest = PULL_REQUEST.exec(name)?.[1];
	if (pullRequest) return { ...preview, build: 'preview', pullRequest: Number(pullRequest) };
	const extra = product.stages.length ? `, ${product.stages.join(', ')}` : '';
	throw new Error(
		`Stage "${name}" is none of prod, shadow, shape, pr-<number>, ${Object.keys(REHEARSALS).join(', ')}${extra}.`
	);
}

function cloudflareTarget(
	product: Product,
	name: string,
	workersSubdomain: string,
	kind: Stage['kind'],
	resolveOrigin: ResolveOrigin
): Pick<Stage, 'web' | 'origin'> {
	const workerName = name === 'prod' ? product.name : `${product.name}-${name}`;
	const platformUrl = `https://${workerName}.${workersSubdomain}.workers.dev`;
	return {
		web: { kind: 'cloudflare', workerName, platformUrl },
		origin: resolveOrigin(kind, platformUrl)
	};
}

function convexDeployment(name: string, kind: Stage['kind']): ConvexDeployment {
	if (name === 'prod') return { type: 'prod' };
	return { type: kind === 'production' ? 'prod' : 'preview', reference: name };
}

export const stageHosting = (name: string, product: Product = PRODUCT): Hosting =>
	decide(name, product).hosting;

export function resolveStage(
	name: string,
	env: NodeJS.ProcessEnv,
	resolveOrigin: ResolveOrigin,
	product: Product = PRODUCT
): Stage {
	const { hosting, ...decided } = decide(name, product);
	const retain = decided.kind === 'production';
	const web = webInput(hosting.web, retain ? 'SITE_URL' : 'DEPLOY_ORIGIN', env);
	const backend = backendInput(hosting.backend, env);
	const target =
		web.kind === 'cloudflare'
			? cloudflareTarget(product, name, web.workersSubdomain, decided.kind, resolveOrigin)
			: {
					web: { kind: web.kind, endpoint: web.endpoint, image: web.image },
					origin: web.origin
				};
	return {
		name,
		...decided,
		...target,
		backend:
			backend.kind === 'cloud'
				? {
						...backend,
						deployment: convexDeployment(name, decided.kind)
					}
				: backend,
		retain,
		outputTail: decided.build === 'production' ? 0 : undefined
	};
}

export function cloudflareWorker(stage: Stage): CloudflareWeb {
	if (stage.web.kind !== 'cloudflare')
		throw new Error(`Stage ${stage.name} has a ${stage.web.kind} web target, not a Worker.`);
	return stage.web;
}

export function convexCloud(stage: Stage): CloudBackend {
	if (stage.backend.kind !== 'cloud')
		throw new Error(`Stage ${stage.name} has a ${stage.backend.kind} backend, not Convex Cloud.`);
	return stage.backend;
}

export function deployableTargets(stage: Stage): {
	readonly web: WebTarget;
	readonly backend: CloudBackend;
} {
	if (stage.backend.kind === 'cloud') return { web: stage.web, backend: stage.backend };
	throw new Error(
		`Stage ${stage.name} targets ${stage.web.kind} and ${stage.backend.kind}: not deployable yet.`
	);
}

export const functionsProps = <Deployment, RootDir>(
	stage: Pick<Stage, 'origin' | 'build' | 'outputTail'>,
	deployment: Deployment,
	rootDir: RootDir
) => ({
	deployment,
	rootDir,
	memo: false,
	...(stage.outputTail !== undefined && { outputTail: stage.outputTail }),
	env: { SITE_URL: stage.origin, CAPABILITY_PROFILE: stage.build }
});
