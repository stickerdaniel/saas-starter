import { PRODUCT } from './product.ts';
import type { RunKey } from './run-key.ts';
import type { Zone } from './stage.ts';

export interface StackInputs {
	readonly zone: Zone;
	readonly convexProjectId: number;
	readonly sha: string;
	readonly runKey: Pick<RunKey, 'name' | 'expiresAt'>;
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

export function zoneInputs(env: NodeJS.ProcessEnv): Pick<StackInputs, 'zone' | 'convexProjectId'> {
	return {
		zone: { productName: PRODUCT.name, workersSubdomain: required(env, 'WORKERS_SUBDOMAIN') },
		convexProjectId: positiveInteger(env, 'CONVEX_PROJECT_ID')
	};
}

export function stackInputs(env: NodeJS.ProcessEnv): StackInputs {
	const sha = required(env, 'DEPLOY_SHA');
	if (!COMMIT_SHA.test(sha)) throw new Error('DEPLOY_SHA must be a full commit SHA.');
	return {
		...zoneInputs(env),
		sha,
		runKey: {
			name: required(env, 'DEPLOY_RUN_KEY_NAME'),
			expiresAt: positiveInteger(env, 'DEPLOY_RUN_KEY_EXPIRES_AT')
		}
	};
}

export function stackInputEnv(inputs: Pick<StackInputs, 'sha' | 'runKey'>): Record<string, string> {
	return {
		DEPLOY_SHA: inputs.sha,
		DEPLOY_RUN_KEY_NAME: inputs.runKey.name,
		DEPLOY_RUN_KEY_EXPIRES_AT: String(inputs.runKey.expiresAt)
	};
}
