import * as Redacted from 'effect/Redacted';
import type { BackendKind, WebKind } from './product.ts';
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
			readonly url: string;
			readonly siteUrl: string;
			readonly adminKey: Redacted.Redacted<string>;
	  };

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

export function backendInput(kind: BackendKind, env: NodeJS.ProcessEnv): BackendInput {
	switch (kind) {
		case 'cloud':
			return { kind, projectId: convexProjectId(env) };
		case 'selfHosted':
			return {
				kind,
				url: origin(env, 'CONVEX_SELF_HOSTED_URL'),
				siteUrl: origin(env, 'CONVEX_SELF_HOSTED_SITE_URL'),
				adminKey: Redacted.make(required(env, 'CONVEX_SELF_HOSTED_ADMIN_KEY'))
			};
	}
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
