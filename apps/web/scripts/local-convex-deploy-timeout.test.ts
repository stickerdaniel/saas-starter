import { describe, expect, it } from 'vitest';
import { parseDeployTimeout } from '@repo/backend/scripts/local-convex-env.ts';

const parse = (value: string | undefined) =>
	parseDeployTimeout({ LOCAL_CONVEX_DEPLOY_TIMEOUT_MS: value });

describe('parseDeployTimeout', () => {
	it('keeps the plugin default when the variable is unset or empty', () => {
		expect(parse(undefined)).toBeUndefined();
		expect(parse(' ')).toBeUndefined();
	});

	it('returns a positive integer of milliseconds', () => {
		expect(parse('300000')).toBe(300_000);
	});

	it.each(['0', '-1', '1.5', 'Infinity', 'five minutes'])('refuses %s', (value) => {
		expect(() => parse(value)).toThrow(`LOCAL_CONVEX_DEPLOY_TIMEOUT_MS="${value}"`);
	});
});
