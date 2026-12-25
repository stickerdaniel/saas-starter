// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandHarness } from './__fixtures__/execution';
import { runGate } from './cli';
import { DeploymentError } from './execution';
import { prepare } from './prepare';

const SECRET = 'invented-secret-4711';
const printed: string[] = [];

beforeEach(() => {
	printed.length = 0;
	vi.spyOn(console, 'error').mockImplementation((...values) => {
		printed.push(values.map(String).join(' '));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	process.exitCode = undefined;
});

function named(name: string): Error {
	const error = new Error(`Provider answered ${SECRET}`, { cause: new Error(SECRET) });
	error.name = name;
	return error;
}

const failingPrepare = (error: unknown) =>
	runGate('prepare', () =>
		prepare(commandHarness().execution, {
			production: null,
			exists: () => true,
			confectPreflight: () => Promise.reject(error)
		})
	);

describe('a deploy failure no stage expected', () => {
	it('names the stage and the error class without the text of the error', async () => {
		await failingPrepare(named('TypeError'));

		expect(printed).toEqual([
			'[unexpected] Deployment failed unexpectedly at stage "Confect codegen" with TypeError.'
		]);
		expect(process.exitCode).toBe(1);
	});

	it.each([
		['an error whose name holds a secret', named(SECRET)],
		['an error whose name is a bare token', named('AKIAINVENTEDTOKEN')],
		['an error whose name holds a class name and more', named(`TypeError\n${SECRET}`)],
		['a thrown string', SECRET]
	])('names only the stage for %s', async (_case, error) => {
		await failingPrepare(error);

		expect(printed).toEqual([
			'[unexpected] Deployment failed unexpectedly at stage "Confect codegen".'
		]);
	});

	it('names the gate for a failure outside its stages', async () => {
		await runGate('after push', () => Promise.reject(named('RangeError')));

		expect(printed).toEqual([
			'[unexpected] Deployment failed unexpectedly at stage "after push" with RangeError.'
		]);
	});

	it('prints an expected failure as its stage wrote it', async () => {
		await failingPrepare(new DeploymentError('configuration', 'SITE_URL is missing.'));

		expect(printed).toEqual(['[configuration] SITE_URL is missing.']);
	});
});
