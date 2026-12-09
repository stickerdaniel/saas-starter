import { ConvexError } from 'convex/values';
import { api, components } from '../../convex/_generated/api';
import {
	createSession,
	createUser,
	harness,
	rawRows,
	type Harness
} from '../account/lifecycle.fixtures';
import { createAuth } from '../authServer';
import type { OrganizationRole } from './schemas';

export { harness, type Harness };

export async function signedIn(t: Harness, options: { impersonatedBy?: string } = {}) {
	const user = await createUser(t);
	const session = await createSession(t, user.id, options);
	return {
		...user,
		sessionId: session.id,
		caller: t.withIdentity({ subject: user.id, sessionId: session.id })
	};
}
export type SignedIn = Awaited<ReturnType<typeof signedIn>>;

let organizations = 0;

export async function createOrganization(owner: SignedIn) {
	const slug = `acme-${++organizations}`;
	const { organizationId } = await owner.caller.mutation(api.organizations.mutations.create, {
		name: 'Acme',
		slug
	});
	return organizationId;
}

export const addMember = (
	t: Harness,
	organizationId: string,
	userId: string,
	role: OrganizationRole
) =>
	t.run(async (ctx) => {
		const member = await createAuth(ctx).api.addMember({
			body: { organizationId, userId, role }
		});
		if (!member) throw new Error('addMember returned no member');
		return member.id;
	});

export const memberRows = async (t: Harness, organizationId: string) =>
	(
		await t.query(components.betterAuth.adapter.findMany, {
			model: 'member',
			where: [{ field: 'organizationId', operator: 'eq', value: organizationId }],
			paginationOpts: { cursor: null, numItems: 500 }
		})
	).page as Array<{ _id: string; userId: string; role: string }>;

export const sessionRows = (t: Harness, userId: string) =>
	rawRows(t, 'session', 'userId', userId) as Promise<
		Array<{ _id: string; activeOrganizationId?: string | null }>
	>;

export const refusal = (call: Promise<unknown>) =>
	call.then(
		(value) => ({ resolved: value }),
		(error: unknown) => (error instanceof ConvexError ? error.data : String(error))
	);

export async function refusals(calls: ReadonlyArray<() => Promise<unknown>>) {
	const results: unknown[] = [];
	for (const call of calls) results.push(await refusal(call()));
	return results;
}
