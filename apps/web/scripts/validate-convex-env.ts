#!/usr/bin/env bun
/**
 * Build-time validation: Ensures all required Convex environment variables are set.
 * Called by deploy.ts before deploying.
 *
 * Required var names are derived from `.env-convex.schema` (varlock) - the single
 * source of truth. Any var whose preceding decorator block does NOT contain
 * `@optional` is considered required.
 *
 * `bun scripts/validate-convex-env.ts --help` lists the flags.
 *
 * For preview deployments, prefer --deployment-name with the actual deployment name
 * instead of --preview-name, as --preview-name uses a separate namespace.
 */

import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	validateCapabilityEnvironment,
	type CapabilityProfile
} from '@repo/backend/shared/dev/features.ts';
import * as Option from 'effect/Option';
import * as Command from 'effect/cli/Command';
import * as Flag from 'effect/cli/Flag';
import { handler, runCli } from './process/cli';
import type { CommandResult } from './process/command-runner';
import { reportCliFailure, withCliSignals } from './release/cli';
import { stripAnsi } from './release/utils';
import {
	createDeploymentExecution,
	DeploymentError,
	requireCommand,
	throwIfStopped,
	type DeploymentExecution
} from './release/execution';

export function getRequiredVarNames(
	content = fs.readFileSync(
		fileURLToPath(import.meta.resolve('@repo/backend/.env-convex.schema')),
		'utf-8'
	)
): string[] {
	const lines = content.split('\n');
	const headerEnd = lines.findIndex((line) => line.trim() === '# ---');
	if (headerEnd === -1)
		throw new DeploymentError('configuration', '.env-convex.schema: missing header separator.');
	const required: string[] = [];
	let currentBlockIsOptional = false;
	for (const raw of lines.slice(headerEnd + 1)) {
		const line = raw.trim();
		if (!line) {
			currentBlockIsOptional = false;
			continue;
		}
		if (line.startsWith('#')) {
			if (line.includes('@optional')) currentBlockIsOptional = true;
			continue;
		}
		const name = line.match(/^([A-Z_][A-Z0-9_]*)=/)?.[1];
		if (name && !currentBlockIsOptional) required.push(name);
	}
	return required;
}

/** Convex CLI 1.42.x permission markers for `convex env list`. */
export function isConvex142EnvListPermissionDenied(result: CommandResult): boolean {
	if (result.ok || result.kind !== 'non_zero_exit') return false;
	const output = stripAnsi(`${result.stdout}\n${result.stderr}`);
	return /\b(ViewEnvironmentVariables|deployment:env:view)\b/i.test(output);
}

export async function validateRequiredConvexEnv(
	deploymentArgs: string[],
	execution = createDeploymentExecution(),
	overlay: Readonly<Record<string, string>> = {}
): Promise<Record<string, string> | null> {
	const required = getRequiredVarNames();
	const result = await execution.run({
		command: 'bunx',
		args: ['convex', 'env', 'list', '--include-values', ...deploymentArgs],
		output: 'capture'
	});
	throwIfStopped(result);
	if (isConvex142EnvListPermissionDenied(result)) {
		console.warn(
			'Skipping Convex env validation: the deploy key cannot list env vars. ' +
				`Ensure these are set on the deployment: ${required.join(', ')}. ` +
				'A missing required var still fails the deploy via backend env validation.'
		);
		return null;
	}
	requireCommand(result, 'Failed to list Convex environment variables.');
	const environment: Record<string, string> = {};
	for (const line of result.stdout.split('\n')) {
		const separator = line.indexOf('=');
		if (separator <= 0) continue;
		const name = line.slice(0, separator);
		if (!/^\w+$/.test(name)) continue;
		environment[name] = line.slice(separator + 1);
	}
	Object.assign(environment, overlay);
	const missing = required.filter((name) => !(name in environment));
	if (missing.length) {
		throw new DeploymentError(
			'configuration',
			'Missing required Convex environment variables: ' +
				missing.join(', ') +
				`\nSet them via: bunx convex env set VARIABLE_NAME value ${deploymentArgs.join(' ')}`
		);
	}
	console.log('All required Convex environment variables are set.');
	return environment;
}

export async function validateConvexEnvironment(
	deploymentArgs: string[],
	expectedProfile: CapabilityProfile | undefined,
	execution = createDeploymentExecution(),
	overlay: Readonly<Record<string, string>> = {}
): Promise<Record<string, string> | null> {
	const environment = await validateRequiredConvexEnv(deploymentArgs, execution, overlay);
	if (!environment) return null;
	if (expectedProfile && environment.CAPABILITY_PROFILE !== expectedProfile) {
		throw new DeploymentError(
			'configuration',
			`Convex capability profile does not match the intended ${expectedProfile} profile.`
		);
	}
	try {
		validateCapabilityEnvironment(environment);
	} catch {
		throw new DeploymentError(
			'configuration',
			'Convex provider configuration is incomplete or invalid for its capability profile.'
		);
	}
	return environment;
}

const PROFILES = ['local', 'test', 'preview', 'production'] as const satisfies CapabilityProfile[];

const command = (execution: DeploymentExecution) =>
	Command.make(
		'validate-convex-env',
		{
			prod: Flag.Boolean('prod').pipe(
				Flag.withDefault(false),
				Flag.withDescription('Check the production deployment')
			),
			deploymentName: Flag.String('deployment-name').pipe(
				Flag.optional,
				Flag.withDescription('Check the deployment of this name')
			),
			previewName: Flag.String('preview-name').pipe(
				Flag.optional,
				Flag.withDescription('Check the preview deployment of this branch (legacy namespace)')
			),
			expectedProfile: Flag.Literals('expected-profile', PROFILES).pipe(
				Flag.optional,
				Flag.withDescription('Require this capability profile')
			)
		},
		handler(async ({ prod, deploymentName, previewName, expectedProfile }) => {
			const deploymentArgs = Option.isSome(deploymentName)
				? ['--deployment-name', deploymentName.value]
				: prod
					? ['--prod']
					: Option.isSome(previewName)
						? ['--preview-name', previewName.value]
						: [];
			await validateConvexEnvironment(
				deploymentArgs,
				Option.getOrUndefined(expectedProfile),
				execution
			);
		})
	).pipe(
		Command.withDescription(
			'Check that a Convex deployment has every required variable. Without a flag: the development deployment.'
		)
	);

export const main = (args?: readonly string[], execution = createDeploymentExecution()) =>
	runCli(command(execution), args);

if (import.meta.main) {
	await withCliSignals((signal) => main(undefined, createDeploymentExecution({ signal }))).then(
		(accepted) => {
			if (!accepted) process.exitCode = 1;
		},
		(error) => {
			reportCliFailure('Convex environment check', error);
			process.exitCode = 1;
		}
	);
}
