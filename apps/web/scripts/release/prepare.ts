import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { confectPreflight } from '@repo/backend/scripts/confect-codegen.ts';
import { parseGateArgs, runGate } from './cli';
import { validateConvexEnv } from './convex-env';
import { checkAborted, DeploymentError, type DeploymentExecution } from './execution';
import { targetFromEnvironment, type ConvexTarget } from './target';

const BACKEND_ROOT = fileURLToPath(
	new URL('..', import.meta.resolve('@repo/backend/scripts/confect-codegen.ts'))
);

const GENERATED_INPUTS = ['@repo/emails/src/generated/index.ts'] as const;

export interface PrepareOptions {
	readonly production: ConvexTarget | null;
	readonly confectPreflight?: typeof confectPreflight;
	readonly generatedInputs?: readonly string[];
}

function generated(specifier: string): boolean {
	try {
		return existsSync(fileURLToPath(import.meta.resolve(specifier)));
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
	await (options.confectPreflight ?? confectPreflight)(BACKEND_ROOT, {
		signal: execution.signal
	});
	checkAborted(execution.signal);
	const missing = (options.generatedInputs ?? GENERATED_INPUTS).filter(
		(specifier) => !generated(specifier)
	);
	if (missing.length)
		throw new DeploymentError(
			'configuration',
			`The backend imports generated files that do not exist: ${missing.join(', ')}. Run bun install to generate them.`
		);
}

export function prepareOptions(args: readonly string[], env: NodeJS.ProcessEnv): PrepareOptions {
	const values = parseGateArgs(args, {
		'validate-production': { type: 'boolean', default: false }
	});
	return {
		production: values['validate-production']
			? targetFromEnvironment(env, { kind: 'production' })
			: null
	};
}

if (import.meta.main) {
	await runGate((execution) =>
		prepare(execution, prepareOptions(process.argv.slice(2), execution.env))
	);
}
