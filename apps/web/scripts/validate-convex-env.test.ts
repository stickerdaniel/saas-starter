// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandHarness as harness, defaultReply } from './release/__fixtures__/execution';
import {
	isConvex142EnvListPermissionDenied,
	main as validateConvexEnvironment
} from './validate-convex-env';
import type { CommandResult } from './process/command-runner';

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function failedResult(output: string): CommandResult {
	return {
		ok: false,
		kind: 'non_zero_exit',
		description: 'bunx convex env list',
		stdout: output,
		stderr: '',
		diagnostic: 'redacted',
		exitCode: 1
	};
}

describe('Convex environment validation entry', () => {
	const ansiPermissionMarker =
		String.fromCharCode(27) + '[31mdeployment:env:view' + String.fromCharCode(27) + '[0m';

	it.each(['ViewEnvironmentVariables', 'deployment:env:view', ansiPermissionMarker])(
		'recognizes the exact Convex env-list permission marker %s',
		(marker) => {
			expect(isConvex142EnvListPermissionDenied(failedResult(marker))).toBe(true);
		}
	);

	it.each(['do not have permission', 'deployment:data:view', 'ViewEnvironmentVariable'])(
		'fails closed for unrelated permission output %s',
		(marker) => {
			expect(isConvex142EnvListPermissionDenied(failedResult(marker))).toBe(false);
		}
	);

	it('accepts the intended profile without exposing provider values', async () => {
		const h = harness();
		await expect(
			validateConvexEnvironment(['--prod', '--expected-profile', 'production'], h.execution)
		).resolves.toBe(true);
		expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('runtime-secret');
	});

	it('rejects a deployment with another capability profile', async () => {
		const mismatch = harness({}, defaultReply);
		await expect(
			validateConvexEnvironment(
				['--deployment-name', 'preview', '--expected-profile', 'production'],
				mismatch.execution
			)
		).rejects.toMatchObject({ code: 'configuration' });
	});

	it.each([
		['a misspelled flag', ['--prd'], '--prod'],
		['an unknown profile', ['--expected-profile', 'staging'], '"preview"'],
		['a flag without its value', ['--deployment-name'], 'Missing value']
	])('reads no deployment for %s and names the fix', async (_case, args, hint) => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const h = harness();
		await expect(validateConvexEnvironment(args, h.execution)).resolves.toBe(false);
		expect(h.spawn).not.toHaveBeenCalled();
		expect(errors.mock.calls.flat().join('\n')).toContain(hint);
	});
});
