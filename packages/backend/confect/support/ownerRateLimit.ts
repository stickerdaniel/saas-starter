import type { MutationCtx } from '../../convex/_generated/server';
import type { SupportOwnerIdentity } from './ownership';
import { ANONYMOUS_GLOBAL_RATE_LIMIT_KEY, supportRateLimiter } from './rateLimit';
import type { AnonymousRateLimitBucket } from './rateLimitAlertFields';

const OWN_BUCKET = {
	supportThreadCreateAnon: { account: 'supportThreadCreate', visitor: 'supportThreadCreate' },
	supportFileUploadAnon: { account: 'supportFileUpload', visitor: 'supportFileUploadVisitor' },
	supportFilePreviewAnon: { account: 'supportFilePreview', visitor: 'supportFilePreviewVisitor' }
} as const satisfies Record<AnonymousRateLimitBucket, Record<'account' | 'visitor', string>>;

/**
 * Takes one token for a support action. Each owner, visitor or account, draws
 * from its own bucket keyed by the server-issued user ID. Visitors also draw
 * from the shared bucket, which caps the cost of all visitors together.
 */
export async function limitSupportOwner(
	ctx: MutationCtx,
	owner: SupportOwnerIdentity,
	shared: AnonymousRateLimitBucket
) {
	const own = OWN_BUCKET[shared][owner.isAnonymous ? 'visitor' : 'account'];
	const status = await supportRateLimiter.limit(ctx, own, { key: owner.ownerId });
	if (!status.ok || !owner.isAnonymous) return status;
	return supportRateLimiter.limit(ctx, shared, { key: ANONYMOUS_GLOBAL_RATE_LIMIT_KEY });
}
