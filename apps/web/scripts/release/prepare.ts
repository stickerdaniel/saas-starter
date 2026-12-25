import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { confectPreflight } from '@repo/backend/scripts/confect-codegen.ts';
import { parseGateArgs, runGate } from './cli';
import { validateConvexEnv, type ManagedConvexEnv } from './convex-env';
import {
	checkAborted,
	DeploymentError,
	requireCommand,
	runStage,
	type DeploymentExecution
} from './execution';
import { hostedTarget, selfHostedTarget, WEB_ROOT, type ConvexTarget } from './target';

const BACKEND_ROOT = fileURLToPath(
	new URL('..', import.meta.resolve('@repo/backend/scripts/confect-codegen.ts'))
);

const GENERATED_INPUTS = ['@repo/emails/src/generated/index.ts'] as const;

export interface PrepareOptions {
	readonly production: ConvexTarget | null;
	readonly managed?: ManagedConvexEnv;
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
	const { production } = options;
	if (production)
		await runStage('production environment check', () =>
			validateConvexEnv(production, 'production', execution, options.managed)
		);
	checkAborted(execution.signal);
	const emails = await runStage('email templates', () =>
		execution.run({
			command: 'bun',
			args: ['run', '--filter', '@repo/emails', 'build:emails'],
			cwd: WEB_ROOT
		})
	);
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
	await runStage('Confect codegen', () =>
		(options.confectPreflight ?? confectPreflight)(BACKEND_ROOT, { signal: execution.signal })
	);
	checkAborted(execution.signal);
}

export function prepareOptions(args: readonly string[], env: NodeJS.ProcessEnv): PrepareOptions {
	const values = parseGateArgs(args, {
		'validate-production': { type: 'boolean', default: false },
		'key-deployment': { type: 'boolean', default: false },
		'managed-site-url': { type: 'string' }
	});
	const siteUrl = values['managed-site-url'];
	if (!values['validate-production']) {
		if (values['key-deployment'] || siteUrl)
			throw new DeploymentError(
				'configuration',
				'--key-deployment and --managed-site-url apply only with --validate-production.'
			);
		return { production: null };
	}
	return {
		production:
			selfHostedTarget(env) ??
			hostedTarget(env, values['key-deployment'] ? { kind: 'keyed' } : { kind: 'production' }),
		...(siteUrl && { managed: { SITE_URL: siteUrl, CAPABILITY_PROFILE: 'production' } })
	};
}

if (import.meta.main) {
	await runGate('prepare', (execution) =>
		prepare(execution, prepareOptions(process.argv.slice(2), execution.env))
	);
}
