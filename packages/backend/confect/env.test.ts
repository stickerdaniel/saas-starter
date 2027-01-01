import { afterEach, describe, expect, it } from 'vitest';
import { CapabilityConfigurationError, requireCapabilityConfiguration, requireEnv } from './env';

const env = process.env as Record<string, string | undefined>;

describe('requireEnv', () => {
	const SECRET_KEY = 'BETTER_AUTH_SECRET';
	const originalSecret = env[SECRET_KEY];

	afterEach(() => {
		if (originalSecret === undefined) {
			delete env[SECRET_KEY];
		} else {
			env[SECRET_KEY] = originalSecret;
		}
	});

	it('returns the env value when set', () => {
		env[SECRET_KEY] = 'real-value';
		expect(requireEnv('BETTER_AUTH_SECRET')).toBe('real-value');
	});

	it('names the missing variable and its feature when unset', () => {
		delete env[SECRET_KEY];
		expect(() => requireEnv('BETTER_AUTH_SECRET', { feature: 'session signing' })).toThrowError(
			/Missing BETTER_AUTH_SECRET \(needed for: session signing\)/
		);
	});
});

describe('requireCapabilityConfiguration', () => {
	it.each(['disabled', 'misconfigured'] as const)(
		'rejects %s configuration without exposing provider details',
		(state) => {
			expect(() =>
				requireCapabilityConfiguration(
					'billing',
					state === 'disabled' ? { state } : { state, issue: 'missing' }
				)
			).toThrowError(CapabilityConfigurationError);
		}
	);

	it('returns only the normalized ready value', () => {
		expect(
			requireCapabilityConfiguration('ai', {
				state: 'ready',
				value: { apiKey: 'configured' }
			})
		).toEqual({ apiKey: 'configured' });
	});
});
