import type { CommandFailure, CommandResult, CommandSpec } from '../process/command-runner';
import type { DeploymentExecution } from './execution';
import { stripAnsi } from './utils';

const REJECTED_BEFORE_EXECUTION = [
	'TooManyConcurrentRequests',
	'ExpiredInQueue',
	'WorkerOverloaded',
	'ExecuteFullError',
	'InitialPermitTimeoutError',
	'IsolateNotClean',
	'UpstreamConnectError'
];
const FAILED_IN_CONVEX = [
	'InternalServerError',
	'OptimisticConcurrencyControlFailure',
	'CommitterFullError'
];
const TRANSIENT_CODES = new Set([...REJECTED_BEFORE_EXECUTION, ...FAILED_IN_CONVEX]);

const UNANSWERED = new Set(['TypeError: fetch failed', 'TypeError: terminated']);

const CLI_FAILURE = /^\S+ Failed to run function "[^"\n]*":\n/gm;
const ERROR_CODE = /^[A-Za-z]{1,64}$/;

export interface ConvexRunFailure {
	readonly reason: string;
	readonly transient: boolean;
}

function cliError(failure: CommandFailure): string | undefined {
	const [, error, ...others] = stripAnsi(failure.diagnostic).split(CLI_FAILURE);
	return others.length === 0 ? error?.trim() : undefined;
}

function answeredCode(error: string): string | undefined {
	const body = error.match(/^Error: (\{.*\})$/)?.[1];
	if (body === undefined) return undefined;
	try {
		const { code } = JSON.parse(body) as { code?: unknown };
		return typeof code === 'string' && ERROR_CODE.test(code) ? code : undefined;
	} catch {
		return undefined;
	}
}

export function convexRunFailure(failure: CommandFailure): ConvexRunFailure {
	if (failure.kind !== 'non_zero_exit')
		return { reason: `The command ended as ${failure.kind}.`, transient: false };
	const error = cliError(failure) ?? '';
	if (UNANSWERED.has(error))
		return { reason: 'The request to Convex got no complete answer.', transient: true };
	const code = answeredCode(error);
	if (code) return { reason: `Convex answered ${code}.`, transient: TRANSIENT_CODES.has(code) };
	const requestId = error.match(/^\w*Error: \[Request ID: ([0-9a-f]+)\] Server Error/)?.[1];
	if (requestId) {
		const thrown = error.match(/^Uncaught (\w*Error)\b/m)?.[1] ?? 'an error';
		return { reason: `The function threw ${thrown} in request ${requestId}.`, transient: false };
	}
	return { reason: 'The Convex CLI printed an unrecognized error.', transient: false };
}

export async function runIdempotentFunction(
	run: DeploymentExecution,
	label: string,
	spec: CommandSpec
): Promise<CommandResult> {
	const { result } = await run.retry(spec, {
		maxAttempts: 5,
		delay: { kind: 'exponential', initialDelayMs: 2_000, maxDelayMs: 10_000 },
		shouldRetry: (failure) => convexRunFailure(failure).transient,
		onFailedAttempt: ({ result: failure, attempt, maxAttempts, nextDelayMs }) => {
			if (nextDelayMs === null) return;
			console.warn(
				`${label}: ${convexRunFailure(failure).reason} Attempt ${attempt} of ${maxAttempts}, next in ${nextDelayMs / 1000} s.`
			);
		}
	});
	return result;
}
