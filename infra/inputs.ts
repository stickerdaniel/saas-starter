import { isIPv4 } from 'node:net';
import * as Redacted from 'effect/Redacted';
import type { BackendForm, BackendKind, WebKind } from './product.ts';
import type { RunKey } from './run-key.ts';

export interface StackInputs {
	readonly sha: string;
	readonly runKey: Pick<RunKey, 'name' | 'expiresAt'>;
}

export type WebInput =
	| { readonly kind: 'cloudflare'; readonly workersSubdomain: string }
	| {
			readonly kind: 'docker';
			readonly endpoint: string;
			readonly origin: string;
			readonly image: string | undefined;
	  };

export type BackendInput =
	| { readonly kind: 'cloud'; readonly projectId: number }
	| {
			readonly kind: 'selfHosted';
			readonly form: 'external';
			readonly url: string;
			readonly siteUrl: string;
			readonly adminKey: Redacted.Redacted<string>;
			readonly internalUrl: string | undefined;
	  }
	| {
			readonly kind: 'selfHosted';
			readonly form: 'managed';
			readonly url: string;
			readonly siteUrl: string;
			readonly instanceSecret: Redacted.Redacted<string>;
			readonly postgresUrl: Redacted.Redacted<string> | undefined;
	  };

export interface BackendChoice {
	readonly kind: BackendKind;
	readonly form: BackendForm;
	readonly postgres: boolean;
}

const COMMIT_SHA = /^[0-9a-f]{40}$/;

export function required(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name];
	if (!value) throw new Error(`${name} is required.`);
	return value;
}

function positiveInteger(env: NodeJS.ProcessEnv, name: string): number {
	const value = Number(required(env, name));
	if (!Number.isSafeInteger(value) || value <= 0)
		throw new Error(`${name} must be a positive integer.`);
	return value;
}

export const convexProjectId = (env: NodeJS.ProcessEnv) =>
	positiveInteger(env, 'CONVEX_PROJECT_ID');

function digestImage(env: NodeJS.ProcessEnv): string | undefined {
	const image = env.DEPLOY_WEB_IMAGE || undefined;
	if (image !== undefined && !/@sha256:[0-9a-f]{64}$/.test(image))
		throw new Error(
			`DEPLOY_WEB_IMAGE must name its digest (<repo>@sha256:<64 hex>), got ${image}.`
		);
	return image;
}

function origin(env: NodeJS.ProcessEnv, name: string): string {
	const value = required(env, name);
	if (!URL.canParse(value)) throw new Error(`${name} must be a URL.`);
	return new URL(value).origin;
}

export function webInput(
	kind: WebKind,
	originVariable: 'SITE_URL' | 'DEPLOY_ORIGIN',
	env: NodeJS.ProcessEnv
): WebInput {
	switch (kind) {
		case 'cloudflare':
			return { kind, workersSubdomain: required(env, 'WORKERS_SUBDOMAIN') };
		case 'docker':
			return {
				kind,
				endpoint: required(env, 'DEPLOY_DOCKER_ENDPOINT'),
				origin: origin(env, originVariable),
				image: digestImage(env)
			};
	}
}

function instanceSecret(env: NodeJS.ProcessEnv): Redacted.Redacted<string> {
	const value = required(env, 'CONVEX_INSTANCE_SECRET');
	if (!/^[0-9a-f]{64}$/i.test(value))
		throw new Error('CONVEX_INSTANCE_SECRET must be 64 hex characters.');
	return Redacted.make(value);
}

export function backendInput(choice: BackendChoice, env: NodeJS.ProcessEnv): BackendInput {
	if (choice.kind === 'cloud') return { kind: 'cloud', projectId: convexProjectId(env) };
	const urls = {
		url: origin(env, 'CONVEX_SELF_HOSTED_URL'),
		siteUrl: origin(env, 'CONVEX_SELF_HOSTED_SITE_URL')
	};
	if (choice.form === 'external')
		return {
			kind: 'selfHosted',
			form: 'external',
			...urls,
			adminKey: Redacted.make(required(env, 'CONVEX_SELF_HOSTED_ADMIN_KEY')),
			internalUrl: env.CONVEX_INTERNAL_URL ? origin(env, 'CONVEX_INTERNAL_URL') : undefined
		};
	return {
		kind: 'selfHosted',
		form: 'managed',
		...urls,
		instanceSecret: instanceSecret(env),
		postgresUrl: choice.postgres ? Redacted.make(required(env, 'CONVEX_POSTGRES_URL')) : undefined
	};
}

export function stackInputs(env: NodeJS.ProcessEnv): StackInputs {
	const sha = required(env, 'DEPLOY_SHA');
	if (!COMMIT_SHA.test(sha)) throw new Error('DEPLOY_SHA must be a full commit SHA.');
	return {
		sha,
		runKey: {
			name: required(env, 'DEPLOY_RUN_KEY_NAME'),
			expiresAt: positiveInteger(env, 'DEPLOY_RUN_KEY_EXPIRES_AT')
		}
	};
}

export function stackInputEnv(inputs: StackInputs): Record<string, string> {
	return {
		DEPLOY_SHA: inputs.sha,
		DEPLOY_RUN_KEY_NAME: inputs.runKey.name,
		DEPLOY_RUN_KEY_EXPIRES_AT: String(inputs.runKey.expiresAt)
	};
}

const PRIVATE_IPV4 = [/^127\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./];

export const isHostLocal = (url: URL) =>
	url.hostname === 'localhost' ||
	url.hostname === '[::1]' ||
	(isIPv4(url.hostname) && PRIVATE_IPV4.some((pattern) => pattern.test(url.hostname)));
