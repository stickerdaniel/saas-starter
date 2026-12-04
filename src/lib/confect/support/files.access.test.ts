// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { signInAs } from '../sessions.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

const PREVIEW_BURST = 30;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

async function signIn(t: Harness) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name: 'Ada',
				email: 'ada@example.com',
				emailVerified: true,
				role: 'user',
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	const session = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId: user._id,
				token: crypto.randomUUID(),
				expiresAt: now + 60_000,
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	return t.withIdentity({ subject: user._id, sessionId: session._id });
}

async function refusal(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const rateLimited = { code: 'RATE_LIMITED', retryAfter: expect.any(Number) };

afterEach(() => {
	vi.restoreAllMocks();
});

describe('support file access', () => {
	it('refuses a preview past the shared anonymous bucket before fetching', async () => {
		const t = harness();
		for (let i = 0; i < PREVIEW_BURST; i++) {
			const { caller } = await signInAs(t, 'visitor');
			await caller.mutation(internal.support.files.checkPreviewAccess, {});
		}
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const fresh = await signInAs(t, 'visitor');

		expect(
			await refusal(
				fresh.caller.action(api.support.files.getAttachmentText, {
					url: 'https://files.test/note.txt'
				})
			)
		).toEqual(rateLimited);
		expect(fetchSpy).not.toHaveBeenCalled();
		await expect(
			(await signIn(t)).mutation(internal.support.files.checkPreviewAccess, {})
		).resolves.toBeNull();
	});
});
