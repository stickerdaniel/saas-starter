import {
	abortableSleep,
	isAbortError,
	runCommand,
	runCommandWithRetry,
	type CommandFailure,
	type CommandRetryOptions,
	type CommandRunnerDependencies,
	type CommandSpec,
	type CommandSuccess
} from '../process/command-runner';
import { stripAnsi } from './utils';

export type ExecutionControls = Pick<CommandSpec, 'signal' | 'timeoutMs'>;

export class DeploymentError extends Error {
	constructor(
		readonly code: 'configuration' | 'command_failed' | 'aborted' | 'timed_out',
		message: string,
		readonly exitCode?: number
	) {
		super(message);
		this.name = 'DeploymentError';
	}
}

export interface CommandErrorOptions {
	/**
	 * Append the command's captured output. The runner masks sensitive build
	 * environment values, but not values the command fetched at runtime, so set
	 * this only for a command whose output holds none.
	 */
	showOutput?: boolean;
}

export function commandError(
	message: string,
	result: CommandFailure,
	{ showOutput = false }: CommandErrorOptions = {}
): DeploymentError {
	// Captures can contain runtime secrets that are not in the build environment
	// (notably `convex env list`), so they stay hidden unless the caller opts in.
	return new DeploymentError(
		result.kind === 'aborted' || result.kind === 'timed_out' ? result.kind : 'command_failed',
		`${message}\n${
			showOutput
				? stripAnsi(result.diagnostic)
				: `${result.description}: ${result.kind}${result.exitCode === undefined ? '' : ` (exit ${result.exitCode})`}`
		}`,
		result.kind === 'non_zero_exit' ? result.exitCode : undefined
	);
}

export function requireCommand(
	result: CommandSuccess | CommandFailure,
	message: string,
	options?: CommandErrorOptions
): asserts result is CommandSuccess {
	if (!result.ok) throw commandError(message, result, options);
}

export function throwIfStopped(result: CommandSuccess | CommandFailure): void {
	if (!result.ok && (result.kind === 'aborted' || result.kind === 'timed_out')) {
		throw commandError('Deployment interrupted.', result);
	}
}

export function checkAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DeploymentError('aborted', 'Deployment aborted.');
}

/** One invocation owns its environment; preview keys never mutate the host process. */
export function createDeploymentExecution(
	options: ExecutionControls & {
		env?: NodeJS.ProcessEnv;
		runner?: Partial<CommandRunnerDependencies>;
	} = {}
) {
	const env = { ...(options.env ?? process.env) };
	// A bounded per-command budget, not a timeout of the entire deployment.
	const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
	const signal = options.signal;
	const specWithControls = (spec: CommandSpec): CommandSpec => ({
		timeoutMs,
		...spec,
		signal,
		env: { ...env, ...spec.env }
	});
	// No alternate execution/retry implementation: both route to the PR 6A boundary.
	return {
		env,
		signal,
		timeoutMs,
		run: (spec: CommandSpec) =>
			runCommand(specWithControls(spec), { ...options.runner, baseEnv: env }),
		retry: (spec: CommandSpec, retry: CommandRetryOptions) =>
			runCommandWithRetry(specWithControls(spec), retry, { ...options.runner, baseEnv: env }),
		/** Waits on the runner's clock and ends as `aborted` when the signal fires. */
		sleep: async (ms: number) => {
			try {
				await (options.runner?.sleep ?? abortableSleep)(ms, signal);
			} catch (error) {
				if (isAbortError(error)) throw new DeploymentError('aborted', 'Deployment aborted.');
				throw error;
			}
			checkAborted(signal);
		}
	};
}

export type DeploymentExecution = ReturnType<typeof createDeploymentExecution>;
