export type Build = 'production' | 'preview';

export type ConvexDeployment =
	{ readonly type: 'prod' } | { readonly type: 'preview'; readonly reference: string };

export interface Zone {
	readonly productName: string;
	readonly workersSubdomain: string;
}

export interface Stage {
	readonly name: string;
	readonly kind: 'production' | 'preview';
	readonly build: Build;
	readonly pullRequest: number | null;
	readonly workerName: string;
	readonly platformUrl: string;
	readonly origin: string;
	readonly convex: ConvexDeployment;
	readonly retain: boolean;
	readonly outputTail: number | undefined;
}

export type ResolveOrigin = (kind: Stage['kind'], platformUrl: string) => string;

const PULL_REQUEST = /^pr-([1-9]\d*)$/;

interface Decided {
	readonly kind: Stage['kind'];
	readonly build: Build;
	readonly pullRequest: number | null;
}

function decide(name: string): Decided {
	if (name === 'prod') return { kind: 'production', build: 'production', pullRequest: null };
	if (name === 'shape') return { kind: 'preview', build: 'production', pullRequest: null };
	if (name === 'shadow') return { kind: 'preview', build: 'preview', pullRequest: null };
	const pullRequest = PULL_REQUEST.exec(name)?.[1];
	if (pullRequest) return { kind: 'preview', build: 'preview', pullRequest: Number(pullRequest) };
	throw new Error(`Stage "${name}" is none of prod, shadow, shape and pr-<number>.`);
}

export function resolveStage(name: string, zone: Zone, resolveOrigin: ResolveOrigin): Stage {
	const decided = decide(name);
	const workerName =
		decided.kind === 'production' ? zone.productName : `${zone.productName}-${name}`;
	const platformUrl = `https://${workerName}.${zone.workersSubdomain}.workers.dev`;
	return {
		name,
		...decided,
		workerName,
		platformUrl,
		origin: resolveOrigin(decided.kind, platformUrl),
		convex: decided.kind === 'production' ? { type: 'prod' } : { type: 'preview', reference: name },
		retain: decided.kind === 'production',
		outputTail: decided.build === 'production' ? 0 : undefined
	};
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
