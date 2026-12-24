import { backendInput, type BackendInput, isHostLocal, webInput } from './inputs.ts';
import {
	type BackendForm,
	type Hosting,
	PRODUCT,
	type Product,
	type StageProxy
} from './product.ts';

export type Build = 'production' | 'preview';

export type ConvexDeployment =
	| { readonly type: 'prod'; readonly reference?: string }
	| { readonly type: 'preview'; readonly reference: string };

export type WebTarget =
	| { readonly kind: 'cloudflare'; readonly workerName: string; readonly platformUrl: string }
	| {
			readonly kind: 'docker';
			readonly endpoint: string;
			readonly image: string | undefined;
			readonly proxy: StageProxy;
	  };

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
export type SelfHostedBackend = Extract<BackendTarget, { readonly kind: 'selfHosted' }>;
export type ManagedBackend = Extract<SelfHostedBackend, { readonly form: 'managed' }>;
export type ExternalBackend = Extract<SelfHostedBackend, { readonly form: 'external' }>;

export interface Stage {
	readonly name: string;
	readonly kind: 'production' | 'preview';
	readonly build: Build;
	readonly pullRequest: number | null;
	readonly slot?: string;
	readonly web: WebTarget;
	readonly backend: BackendTarget;
	readonly origin: string;
	readonly retain: boolean;
	readonly outputTail: number | undefined;
}

export type ResolveOrigin = (kind: Stage['kind'], platformUrl: string) => string;

const PULL_REQUEST = /^pr-([1-9]\d*)$/;
const HOST_PULL_REQUEST = /^selfhost-pr-([1-9]\d*)$/;

export function hostPullRequest(name: string): number | undefined {
	const number = HOST_PULL_REQUEST.exec(name)?.[1];
	return number === undefined ? undefined : Number(number);
}

interface Rehearsal extends Hosting {
	readonly build: Build;
	readonly form?: BackendForm;
	readonly proxy?: StageProxy;
}

const MANAGED_PREVIEW = {
	web: 'docker',
	backend: 'selfHosted',
	build: 'preview',
	form: 'managed'
} as const satisfies Rehearsal;

const HOST_PREVIEW = { ...MANAGED_PREVIEW, proxy: 'shared' } as const satisfies Rehearsal;

export const SHARED_REHEARSALS = ['preview-1', 'preview-10'] as const;

const REHEARSALS: Readonly<Record<string, Rehearsal>> = {
	selfhost: MANAGED_PREVIEW,
	'selfhost-suite': MANAGED_PREVIEW,
	'selfhost-external': {
		web: 'docker',
		backend: 'selfHosted',
		build: 'production',
		form: 'external',
		proxy: 'external'
	},
	'selfhost-web': { web: 'docker', backend: 'cloud', build: 'preview' },
	...Object.fromEntries(SHARED_REHEARSALS.map((name) => [name, HOST_PREVIEW]))
};

interface Decided {
	readonly kind: Stage['kind'];
	readonly build: Build;
	readonly pullRequest: number | null;
	readonly hosting: Hosting;
	readonly form?: BackendForm;
	readonly proxy?: StageProxy;
}

function decide(name: string, product: Product): Decided {
	const production = { kind: 'production', build: 'production', pullRequest: null } as const;
	const preview = { kind: 'preview', pullRequest: null, hosting: product.hosting.preview } as const;
	if (name === 'prod' || product.stages.includes(name))
		return { ...production, hosting: product.hosting.production };
	const hosted = hostPullRequest(name);
	const docker = hosted === undefined ? REHEARSALS[name] : HOST_PREVIEW;
	if (docker) {
		const { build, form, proxy, ...hosting } = docker;
		return { kind: 'preview', build, pullRequest: hosted ?? null, hosting, form, proxy };
	}
	if (name === 'shape') return { ...preview, build: 'production' };
	if (name === 'shadow') return { ...preview, build: 'preview' };
	const pullRequest = PULL_REQUEST.exec(name)?.[1];
	if (pullRequest) return { ...preview, build: 'preview', pullRequest: Number(pullRequest) };
	const extra = product.stages.length ? `, ${product.stages.join(', ')}` : '';
	throw new Error(
		`Stage "${name}" is none of prod, shadow, shape, pr-<number>, selfhost-pr-<number>, ${Object.keys(REHEARSALS).join(', ')}${extra}.`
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

export function stageProxy(name: string, product: Product = PRODUCT): StageProxy | undefined {
	const { hosting, proxy } = decide(name, product);
	return hosting.web === 'docker' ? (proxy ?? product.web.proxy) : undefined;
}

export const previewHost = (product: Pick<Product, 'name'> = PRODUCT) => ({
	network: `${product.name}-previews`,
	proxy: `${product.name}-previews-proxy`
});

export function resolveStage(
	name: string,
	env: NodeJS.ProcessEnv,
	resolveOrigin: ResolveOrigin,
	product: Product = PRODUCT
): Stage {
	const { hosting, form, proxy, ...decided } = decide(name, product);
	const retain = decided.kind === 'production';
	const slot = proxy === 'shared' ? env.DEPLOY_PREVIEW_SLOT || undefined : undefined;
	const previewLabel = proxy === 'shared' ? (slot ?? name) : undefined;
	const web = webInput(
		hosting.web,
		previewLabel === undefined
			? { variable: retain ? 'SITE_URL' : 'DEPLOY_ORIGIN' }
			: { previewLabel },
		env
	);
	const backend = backendInput(
		{
			kind: hosting.backend,
			form: form ?? product.backend.form,
			postgres: product.backend.postgres !== undefined && previewLabel === undefined,
			previewLabel
		},
		env
	);
	const target =
		web.kind === 'cloudflare'
			? cloudflareTarget(product, name, web.workersSubdomain, decided.kind, resolveOrigin)
			: {
					web: {
						kind: web.kind,
						endpoint: web.endpoint,
						image: web.image,
						proxy: proxy ?? product.web.proxy
					},
					origin: web.origin
				};
	if (backend.kind === 'selfHosted')
		for (const [what, value] of [
			['CONVEX_SELF_HOSTED_URL', backend.url],
			['CONVEX_SELF_HOSTED_SITE_URL', backend.siteUrl]
		] as const) {
			const url = new URL(value);
			if (url.protocol === 'http:' && (retain || !isHostLocal(url)))
				throw new Error(
					`${what} ${value} is plain HTTP: only a rehearsal on a loopback or private address takes it.`
				);
		}
	if (
		backend.kind === 'selfHosted' &&
		backend.form === 'managed' &&
		(target.web.kind !== 'docker' || target.web.proxy === 'external')
	)
		throw new Error(
			`Stage ${name} runs a managed backend, which needs a docker web target with the caddy proxy.`
		);
	return {
		name,
		...decided,
		...(slot && { slot }),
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

export const sharedHostWeb = ({ web }: Pick<Stage, 'web'>): DockerWeb | undefined =>
	web.kind === 'docker' && web.proxy === 'shared' ? web : undefined;

export const managedBackend = (stage: Pick<Stage, 'backend'>): ManagedBackend | undefined =>
	stage.backend.kind === 'selfHosted' && stage.backend.form === 'managed'
		? stage.backend
		: undefined;

export const functionsProps = <RootDir, Value = never>(
	stage: Pick<Stage, 'origin' | 'build' | 'outputTail'>,
	rootDir: RootDir,
	env: Readonly<Record<string, Value>> = {}
) => ({
	rootDir,
	memo: false,
	...(stage.outputTail !== undefined && { outputTail: stage.outputTail }),
	env: { ...env, SITE_URL: stage.origin, CAPABILITY_PROFILE: stage.build }
});
