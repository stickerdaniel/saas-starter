import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { sanitizedGitEnv } from '../../packages/tooling/src/git-context';
import type { SanitizedCommandOptions } from '../terminal-output';
import { CHECKOUT_LAYOUT, resolveCommand, type ResolvedCommand } from './layout';
import { runCommand } from './process';
import { printHeader } from './report';
import type { CheckRun } from './run';

/**
 * The compatibility child gets a scrubbed environment, not an isolated one. Isolating here
 * would be irreversible: `isolatedGitEnv()` blanks the global and system config paths, and a
 * child cannot recover what its own environment no longer names. The checker needs that
 * configuration for its explicit baseline fetch, which relies on `url.*.insteadOf`, the
 * credential helper, the proxy and the CA bundle. A baseline reachable only through a URL
 * rewrite becomes unreachable once that configuration is removed, so the checker keeps it
 * for the explicit fetch. Isolation belongs to the child, which applies it per call. Partial-clone lazy
 * reads remain isolated and can fail closed when they need external transport
 * configuration; see `isolatedGitEnv()` in `convex-consumer-compat.ts`.
 */
export function compatibilityInvocation(
	ciMode = false,
	task: ResolvedCommand = resolveCommand(CHECKOUT_LAYOUT, CHECKOUT_LAYOUT.tasks['convex compat'])
) {
	const env = sanitizedGitEnv();
	if (ciMode) env.CI = 'true';
	return {
		command: process.execPath,
		args: [...task.args],
		options: { env, cwd: task.cwd } satisfies SanitizedCommandOptions
	};
}

export async function checkCompatibility<O extends Owner>(run: CheckRun<O>): Promise<void> {
	printHeader(run.step, 'Convex consumer compatibility');
	const invocation = compatibilityInvocation(
		run.ciMode,
		resolveCommand(run.layout, run.layout.tasks['convex compat'])
	);
	await runCommand(invocation.command, invocation.args, invocation.options);
	run.ledger.ran('convex compat');
	console.log('\n');
}
