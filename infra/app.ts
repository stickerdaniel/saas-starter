import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { blankCredentials } from './credentials.ts';
import { PRODUCT } from './product.ts';
import type { Build, ResolveOrigin, Stage } from './stage.ts';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..');
export const WEB_ROOT = path.join(REPO_ROOT, 'apps/web');
export const BACKEND_ROOT = path.join(REPO_ROOT, 'packages/backend');
export const WEB_ARTIFACT = {
	outdir: 'dist',
	serverEntry: 'dist/server/index.js',
	clientDirectory: '.svelte-kit/cloudflare'
} as const;
export const webWorkerFiles = (root: string) => ({
	main: path.join(root, WEB_ARTIFACT.serverEntry),
	assets: path.join(root, WEB_ARTIFACT.clientDirectory)
});
export const WORKER_SIZE_LIMIT = 67_108_864;

const RELEASE = 'apps/web/scripts/release';

export const WEB_COMPATIBILITY = {
	date: PRODUCT.compatibilityDate,
	flags: ['nodejs_compat', 'new_module_registry']
};

export interface AppStageInput {
	readonly runtime?: 'worker' | 'node';
	readonly build: Build;
	readonly origin: string;
	readonly sha: string;
	readonly convex?: { readonly url: string; readonly siteUrl: string };
}

export interface RuntimeBindings {
	readonly vars: Record<string, string>;
	readonly secrets: Record<string, string>;
}

function stackInput<T>(args: readonly string[], env: Readonly<Record<string, string>> = {}): T {
	try {
		return JSON.parse(
			execFileSync('bun', [`${RELEASE}/stack-inputs.ts`, ...args], {
				cwd: REPO_ROOT,
				env: { ...process.env, ...env, ...blankCredentials() },
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe']
			})
		) as T;
	} catch (error) {
		const stderr = (error as { stderr?: string }).stderr?.trim();
		throw new Error(stderr || `The app refused stack-inputs ${args[0]}.`, { cause: error });
	}
}

function stageArgs(input: AppStageInput): string[] {
	return [
		...(input.runtime ? ['--runtime', input.runtime] : []),
		'--build',
		input.build,
		'--origin',
		input.origin,
		'--sha',
		input.sha,
		...(input.convex
			? ['--convex-url', input.convex.url, '--convex-site-url', input.convex.siteUrl]
			: [])
	];
}

export const appOrigin: ResolveOrigin = (kind, platformUrl) =>
	stackInput<string>(['origin', '--kind', kind, '--platform-url', platformUrl]);

export const appBuildMap = (input: AppStageInput) =>
	stackInput<Record<string, string>>(['build', ...stageArgs(input)]);

export const appRuntime = (input: AppStageInput, env: Readonly<Record<string, string>> = {}) =>
	stackInput<RuntimeBindings>(['runtime', ...stageArgs(input)], env);

export const appWorkerRoutes = () => stackInput<string[]>(['routes']);

export const buildEnvFor = (input: AppStageInput) => ({
	...appBuildMap(input),
	...blankCredentials()
});

export function gateCommands(stage: Stage): {
	readonly prepare: string;
	readonly afterPush: string;
} {
	const keyed = stage.backend.kind === 'cloud' ? ['--key-deployment'] : [];
	const managed = [...keyed, '--managed-site-url', stage.origin];
	return stage.build === 'production'
		? {
				prepare: ['bun', `${RELEASE}/prepare.ts`, '--validate-production', ...managed].join(' '),
				afterPush: ['bun', `${RELEASE}/after-push.ts`, ...managed].join(' ')
			}
		: {
				prepare: ['bun', `${RELEASE}/prepare.ts`].join(' '),
				afterPush: [
					'bun',
					`${RELEASE}/after-push.ts`,
					...keyed,
					'--preview-site-url',
					stage.origin,
					...(stage.backend.kind === 'selfHosted' ? ['--require-seed'] : [])
				].join(' ')
			};
}
