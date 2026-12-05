import { RateLimiter, MINUTE, HOUR } from '@convex-dev/rate-limiter';
import { components } from '../../convex/_generated/api';
import { BILLING_OUTAGE_LIMITS, billingOutageWindow } from '../rateLimit';

/**
 * Rate limiter for AI Chat (Pro-only feature)
 *
 * Per-user limits. No global LLM cap since this is a paid feature
 * and a global cap would limit paying users during high-traffic periods;
 * only replies admitted while Autumn is unavailable share a deployment budget.
 */
export const aiChatRateLimiter = new RateLimiter(components.rateLimiter, {
	// Per-user message rate
	// Token bucket: 5-message burst for natural conversation, then 1 every 12s sustained
	aiChatMessage: {
		kind: 'token bucket',
		rate: 5,
		period: MINUTE,
		capacity: 5
	},

	// Per-user file upload rate
	// Token bucket: 10-file burst for batch uploads, sustained 10/hour
	aiChatFileUpload: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 10
	},

	// Per-user text-attachment preview reads (getAttachmentText)
	// Generous: previews are cheap and the file URL is already public.
	aiChatFilePreview: {
		kind: 'token bucket',
		rate: 120,
		period: HOUR,
		capacity: 30
	},

	// Per-user thread creation (createThread + getOrCreateWarmThread)
	// Token bucket: 10-thread burst, sustained 10/hour
	aiChatThreadCreate: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 10
	},

	aiChatOutageAllowance: billingOutageWindow(BILLING_OUTAGE_LIMITS.aiChatRepliesPerAccount),
	aiChatOutageBudget: billingOutageWindow(BILLING_OUTAGE_LIMITS.aiChatRepliesPerDeployment)
});
