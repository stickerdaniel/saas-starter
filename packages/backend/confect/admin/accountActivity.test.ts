// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { createFunctionHandle } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { convexModules, preloadModules } from '../convexTest.modules';
import { countActiveAccounts } from './accountActivity';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);

const HOUR = 60 * 60 * 1000;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	return t;
};
type Harness = ReturnType<typeof harness>;

const documentId = (document: unknown) => (document as { _id: string })._id;

const handles = (t: Harness) =>
	t.run(async () => ({
		onCreateHandle: await createFunctionHandle(internal.auth.onCreate),
		onUpdateHandle: await createFunctionHandle(internal.auth.onUpdate),
		onDeleteHandle: await createFunctionHandle(internal.auth.onDelete)
	}));

async function signIn(t: Harness, isAnonymous: boolean) {
	const { onCreateHandle } = await handles(t);
	const now = Date.now();
	const userId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'user',
				data: {
					name: 'Ada',
					email: `${crypto.randomUUID()}@example.test`,
					emailVerified: true,
					isAnonymous,
					createdAt: now,
					updatedAt: now
				}
			},
			onCreateHandle
		})
	);
	const sessionId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'session',
				data: {
					userId,
					token: crypto.randomUUID(),
					expiresAt: now + 7 * 24 * HOUR,
					createdAt: now,
					updatedAt: now
				}
			},
			onCreateHandle
		})
	);
	return { userId, sessionId };
}

const activeAccounts = (t: Harness) =>
	t.run((ctx) => countActiveAccounts(ctx, Date.now() - 24 * HOUR));

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('account activity', () => {
	it('counts accounts with a session in the last 24 hours and leaves visitors out', async () => {
		const t = harness();
		await signIn(t, false);
		await signIn(t, false);
		await signIn(t, true);

		await expect(activeAccounts(t)).resolves.toBe(2);
	});

	it('counts an account again after its session refreshes', async () => {
		const t = harness();
		const { sessionId } = await signIn(t, false);
		vi.setSystemTime(Date.now() + 25 * HOUR);
		await expect(activeAccounts(t)).resolves.toBe(0);

		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'session',
				where: [{ field: '_id', operator: 'eq', value: sessionId }],
				update: { updatedAt: Date.now() }
			},
			onUpdateHandle: (await handles(t)).onUpdateHandle
		});

		await expect(activeAccounts(t)).resolves.toBe(1);
	});

	it('forgets a deleted account', async () => {
		const t = harness();
		const { userId } = await signIn(t, false);

		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: userId }] },
			onDeleteHandle: (await handles(t)).onDeleteHandle
		});

		await expect(activeAccounts(t)).resolves.toBe(0);
	});
});
