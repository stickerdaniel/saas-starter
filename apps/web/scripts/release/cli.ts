import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { createDeploymentExecution, DeploymentError, type DeploymentExecution } from './execution';

/**
 * The entrypoint reports a failure once, without raw provider errors. A message
 * carries a command capture only where its step opted in with `showOutput`.
 */
export function reportCliFailure(error: unknown): void {
	console.error(
		error instanceof DeploymentError
			? `[${error.code}] ${error.message}`
			: 'Deployment failed unexpectedly.'
	);
}

/** Keep handlers installed until the runner has settled its children, then release them. */
export async function withCliSignals<T>(main: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const controller = new AbortController();
	const abort = () => controller.abort();
	process.on('SIGINT', abort);
	process.on('SIGTERM', abort);
	try {
		return await main(controller.signal);
	} finally {
		process.off('SIGINT', abort);
		process.off('SIGTERM', abort);
	}
}

export function parseGateArgs<const T extends ParseArgsOptionsConfig>(
	args: readonly string[],
	options: T
) {
	try {
		return parseArgs({ args: [...args], options, strict: true, allowPositionals: false }).values;
	} catch (error) {
		throw new DeploymentError(
			'configuration',
			error instanceof Error ? error.message : 'Invalid gate arguments.'
		);
	}
}

export async function runGate(
	gate: (execution: DeploymentExecution) => Promise<void>
): Promise<void> {
	await withCliSignals(async (signal) => {
		try {
			await gate(createDeploymentExecution({ signal }));
		} catch (error) {
			reportCliFailure(error);
			process.exitCode = 1;
		}
	});
}
