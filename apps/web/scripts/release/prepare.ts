import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { confectPreflight } from '@repo/backend/scripts/confect-codegen.ts';
import { parseGateArgs, runGate } from './cli';
import { validateConvexEnv } from './convex-env';
import {
	checkAborted,
	DeploymentError,
	requireCommand,
	type DeploymentExecution
} from './execution';
import { hostedTarget, selfHostedTarget, WEB_ROOT, type ConvexTarget } from './target';

const BACKEND_ROOT = fileURLToPath(
	new URL('..', import.meta.resolve('@repo/backend/scripts/confect-codegen.ts'))
);

const GENERATED_INPUTS = ['@repo/emails/src/generated/index.ts'] as const;

export interface PrepareOptions {
	readonly production: ConvexTarget | null;
	readonly confectPreflight?: typeof confectPreflight;
	readonly exists?: (path: string) => boolean;
}

function generated(specifier: string, exists: (path: string) => boolean): boolean {
	try {
		return exists(fileURLToPath(import.meta.resolve(specifier)));
	} catch {
		return false;
	}
}

export async function prepare(
	execution: DeploymentExecution,
	options: PrepareOptions
): Promise<void> {
	checkAborted(execution.signal);
	if (options.production) await validateConvexEnv(options.production, 'production', execution);
	checkAborted(execution.signal);
	const emails = await execution.run({
		command: 'bun',
		args: ['run', '--filter', '@repo/emails', 'build:emails'],
		cwd: WEB_ROOT
	});
	requireCommand(
		emails,
		'Failed to generate the email templates. Run `bun run --filter @repo/emails build:emails` to see the template errors.'
	);
	const missing = GENERATED_INPUTS.filter(
		(specifier) => !generated(specifier, options.exists ?? existsSync)
	);
	if (missing.length)
		throw new DeploymentError(
			'configuration',
			`The backend imports generated files that do not exist: ${missing.join(', ')}.`
		);
	checkAborted(execution.signal);
	await (options.confectPreflight ?? confectPreflight)(BACKEND_ROOT, {
		signal: execution.signal
	});
	checkAborted(execution.signal);
}

export function prepareOptions(args: readonly string[], env: NodeJS.ProcessEnv): PrepareOptions {
	const values = parseGateArgs(args, {
		'validate-production': { type: 'boolean', default: false }
	});
	return {
		production: values['validate-production']
			? (selfHostedTarget(env) ?? hostedTarget(env, { kind: 'production' }))
			: null
	};
}

if (import.meta.main) {
	await runGate((execution) =>
		prepare(execution, prepareOptions(process.argv.slice(2), execution.env))
	);
}
