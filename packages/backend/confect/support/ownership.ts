import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { authComponent } from '../authComponent';
import { isVisitor } from '../utils/visitor';

export type SupportOwnerIdentity = {
	ownerId: string;
	isAnonymous: boolean;
};

export async function getSupportOwnerIdentity(
	ctx: QueryCtx | MutationCtx
): Promise<SupportOwnerIdentity | null> {
	const authUser = await authComponent.safeGetAuthUser(ctx);
	return authUser ? { ownerId: authUser._id, isAnonymous: isVisitor(authUser) } : null;
}
