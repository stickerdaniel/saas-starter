import type { TestConvex } from 'convex-test';
import { components } from '../convex/_generated/api';
import type schema from '../convex/schema';

type Kind = 'visitor' | 'account';

const documentId = (document: unknown) => (document as { _id: string })._id;

export async function signInAs(
	t: TestConvex<typeof schema>,
	kind: Kind,
	email = `${crypto.randomUUID()}@example.test`
) {
	const now = Date.now();
	const userId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'user',
				data: {
					name: kind === 'visitor' ? 'Anonymous' : 'Ada',
					email,
					emailVerified: true,
					isAnonymous: kind === 'visitor',
					role: 'user',
					createdAt: now,
					updatedAt: now
				}
			}
		})
	);
	const sessionId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'session',
				data: {
					userId,
					token: crypto.randomUUID(),
					expiresAt: now + 24 * 60 * 60 * 1000,
					createdAt: now,
					updatedAt: now
				}
			}
		})
	);
	return { userId, caller: t.withIdentity({ subject: userId, sessionId }) };
}
