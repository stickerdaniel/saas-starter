// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';

const secret = 'test-secret';
const agent = await preloadComponent.agent();
const betterAuth = await preloadComponent.betterAuth();

beforeEach(() => vi.stubEnv('AUTH_E2E_TEST_SECRET', secret));
afterEach(() => vi.unstubAllEnvs());

it('puts only the seeded threads the caller hands off on the admin list', async () => {
	const t = convexTest(schema, convexModules);
	agent.register(t);
	betterAuth.register(t);
	const admin = await signInAs(t, 'account');
	await t.mutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [{ field: '_id', value: admin.userId }],
			update: { role: 'admin' }
		}
	});
	const seed = (title: string, handOff: { isHandedOff?: boolean }) =>
		t.mutation(api.tests.createAnonymousSupportThread, {
			secret,
			anonymousUserId: `anon_${crypto.randomUUID()}`,
			title,
			...handOff
		});

	await seed('by default', {});
	await seed('kept', { isHandedOff: false });
	const { threadIds } = await seed('handed off', { isHandedOff: true });

	const { page } = await admin.caller.query(api.admin.support.queries.listThreadsForAdmin, {
		filter: 'all'
	});
	expect(page.map((thread) => thread._id)).toEqual(threadIds);
});
