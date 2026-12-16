import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('local Convex backend telemetry isolation', () => {
	it('never turns the E2E helper secret into provider readiness', () => {
		const source = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
		const helperSecret = source.indexOf('// AUTH_E2E_TEST_SECRET authorizes test helpers only');
		const profile = source.indexOf('// Launcher ownership is last', helperSecret);
		const e2eEnvironment = source.slice(helperSecret, profile);

		expect(helperSecret).toBeGreaterThanOrEqual(0);
		expect(profile).toBeGreaterThan(helperSecret);
		expect(e2eEnvironment).not.toContain('OPENROUTER_API_KEY');
		expect(source).toContain('getManagedProviderUpdates(isTestMode ? {} : convexLocalEnv)');
	});
});
