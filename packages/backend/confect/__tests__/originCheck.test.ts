// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

beforeEach(() => {
	vi.stubEnv('SITE_URL', 'https://origin-check.test');
	vi.stubEnv('BETTER_AUTH_SECRET', 'origin-check-test-secret-value');
	vi.stubEnv('RESEND_API_KEY', 're_test');
	vi.stubEnv('AUTH_EMAIL', 'team@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

it.each([
	{
		path: '/sign-up/email',
		body: { email: 'ada@example.com', password: 'correct horse battery staple', name: 'Ada' }
	},
	{ path: '/sign-in/anonymous', body: {} }
])('refuses $path from a foreign origin', async ({ path, body }) => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);

	const response = await t.fetch(`/api/auth${path}`, {
		method: 'POST',
		headers: { origin: 'https://evil.test', 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});

	expect(response.status).toBe(403);
	const users = await t.query(components.betterAuth.adapter.findMany, {
		model: 'user',
		paginationOpts: { numItems: 10, cursor: null }
	});
	expect(users.page).toEqual([]);
});
