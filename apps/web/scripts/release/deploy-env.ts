import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { CloudflareBuild } from '../build-target';
import { WEB_ROOT } from './target';

export const RUNTIME_ONLY_ITEMS = ['CONVEX_INTERNAL_URL', 'AUTH_E2E_TEST_SECRET'] as const;

export const RUNTIME_ITEMS = [
	'VARLOCK_ENV',
	'PUBLIC_CONVEX_URL',
	'PUBLIC_CONVEX_SITE_URL',
	'PUBLIC_POSTHOG_API_KEY',
	'PUBLIC_POSTHOG_HOST',
	'PUBLIC_POSTHOG_ALLOWED_HOSTS',
	'PUBLIC_SENTRY_DSN',
	'PUBLIC_SNAPDOM_PROXY_URL',
	'PUBLIC_SITE_URL',
	...RUNTIME_ONLY_ITEMS
] as const;

export const BUILD_OR_DEPLOY_ITEMS = [
	'CONVEX_DEPLOYMENT',
	'VITE_TOLGEE_API_URL',
	'VITE_TOLGEE_API_KEY',
	'TOLGEE_API_KEY',
	'AUTUMN_SECRET_KEY',
	'AUTUMN_PROD_SECRET_KEY',
	'SENTRY_AUTH_TOKEN',
	'SENTRY_ORG',
	'SENTRY_PROJECT',
	'SITE_URL',
	'APP_BUILD_SHA',
	'CONVEX_DEPLOY_KEY',
	'CONVEX_PROJECT_ID',
	'NODE_ADAPTER',
	'CF_ACCESS_CLIENT_ID',
	'CF_ACCESS_CLIENT_SECRET',
	'CLOUDFLARE_BUILD',
	'WORKERS_SUBDOMAIN',
	'CF_PURGE_TOKEN',
	'CF_ZONE_ID',
	'CI',
	'RESEND_API_KEY',
	'AUTH_EMAIL'
] as const;

export const STAGE_RUNTIMES = ['worker', 'node'] as const;

export type StageRuntime = (typeof STAGE_RUNTIMES)[number];

export const IMAGE_BUILD_ITEMS = [
	'PUBLIC_POSTHOG_API_KEY',
	'PUBLIC_POSTHOG_HOST',
	'PUBLIC_POSTHOG_ALLOWED_HOSTS',
	'PUBLIC_SENTRY_DSN',
	'PUBLIC_SNAPDOM_PROXY_URL',
	'SENTRY_AUTH_TOKEN',
	'SENTRY_ORG',
	'SENTRY_PROJECT'
] as const;

const PREVIEW_BLANKS = [
	'PUBLIC_POSTHOG_API_KEY',
	'PUBLIC_POSTHOG_HOST',
	'PUBLIC_POSTHOG_ALLOWED_HOSTS',
	'PUBLIC_SENTRY_DSN',
	'SENTRY_AUTH_TOKEN',
	'SENTRY_ORG',
	'SENTRY_PROJECT'
] as const;

export interface ConvexUrls {
	readonly url: string;
	readonly siteUrl: string;
}

export interface StageEnvInput {
	readonly runtime: StageRuntime;
	readonly build: CloudflareBuild;
	readonly origin: string;
	readonly sha: string;
	readonly convex?: ConvexUrls;
}

const blanks = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, '']));

const imageBuildValues = (env: NodeJS.ProcessEnv) =>
	Object.fromEntries(
		IMAGE_BUILD_ITEMS.flatMap((name) => {
			const value = env[name];
			return value ? [[name, value]] : [];
		})
	);

export function buildMap(
	input: StageEnvInput,
	env: NodeJS.ProcessEnv = {}
): Record<string, string> {
	return {
		...(input.runtime === 'node' && imageBuildValues(env)),
		...stageValues(input),
		...blanks(RUNTIME_ONLY_ITEMS)
	};
}

function stageValues(input: StageEnvInput): Record<string, string> {
	return {
		...(input.runtime === 'node' ? { NODE_ADAPTER: '1' } : { CLOUDFLARE_BUILD: input.build }),
		VARLOCK_ENV: input.build,
		...(input.convex && {
			PUBLIC_CONVEX_URL: input.convex.url,
			PUBLIC_CONVEX_SITE_URL: input.convex.siteUrl
		}),
		PUBLIC_SITE_URL: input.origin,
		SITE_URL: input.origin,
		APP_BUILD_SHA: input.sha,
		__VARLOCK_ENV: '',
		...(input.build === 'preview' && blanks(PREVIEW_BLANKS))
	};
}

interface GraphItem {
	readonly value?: unknown;
	readonly isSensitive?: boolean;
}

interface VarlockGraph {
	readonly config: Record<string, GraphItem>;
	readonly overrideKeys?: readonly string[];
	readonly [key: string]: unknown;
}

export interface RuntimeBindings {
	readonly vars: Record<string, string>;
	readonly secrets: Record<string, string>;
}

const isRuntimeItem = (name: string): boolean =>
	(RUNTIME_ITEMS as readonly string[]).includes(name);

export function projectRuntimeGraph(graph: VarlockGraph): RuntimeBindings {
	const config = Object.fromEntries(
		Object.entries(graph.config).filter(([name]) => isRuntimeItem(name))
	);
	const vars: Record<string, string> = {};
	const secrets: Record<string, string> = {};
	for (const [name, item] of Object.entries(config)) {
		if (item.value === undefined || item.value === '') continue;
		(item.isSensitive ? secrets : vars)[name] = String(item.value);
	}
	secrets.__VARLOCK_ENV = JSON.stringify({
		...graph,
		config,
		overrideKeys: graph.overrideKeys?.filter(isRuntimeItem)
	});
	return { vars, secrets };
}

export function loadVarlockGraph(env: NodeJS.ProcessEnv): VarlockGraph {
	return JSON.parse(
		execFileSync(
			path.join(WEB_ROOT, 'node_modules/.bin/varlock'),
			['load', '--format', 'json-full', '--compact'],
			{ cwd: WEB_ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
		)
	);
}

const runtimeOnly = (values: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(values).filter(([name]) =>
			(RUNTIME_ONLY_ITEMS as readonly string[]).includes(name)
		)
	);

export function runtimeBindings(
	input: StageEnvInput,
	env: NodeJS.ProcessEnv = process.env
): RuntimeBindings {
	const bindings = projectRuntimeGraph(loadVarlockGraph({ ...env, ...stageValues(input) }));
	return input.runtime === 'node'
		? { vars: runtimeOnly(bindings.vars), secrets: runtimeOnly(bindings.secrets) }
		: bindings;
}
