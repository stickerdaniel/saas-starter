import { RateLimiter, MINUTE, HOUR } from '@convex-dev/rate-limiter';
import { components } from '../../convex/_generated/api';

/**
 * Key of the shared bucket every visitor draws from in addition to its own.
 * The saturation alert (rateLimitAlerts.ts) samples this key.
 */
export const ANONYMOUS_GLOBAL_RATE_LIMIT_KEY = 'anonymous-global';

const NEW_VISITOR_RATE = {
	kind: 'token bucket',
	rate: 100,
	period: HOUR,
	capacity: 30
} as const;

/**
 * Rate limits of the support agent. Every key is a server-verified Better Auth
 * user ID, a visitor's included, or ANONYMOUS_GLOBAL_RATE_LIMIT_KEY. Thread
 * creation, uploads and previews take a visitor's token from a bucket under
 * its own ID and from the shared *Anon bucket (ownerRateLimit.ts). Messages
 * use supportMessageAnon per visitor, and globalLLM caps model calls for
 * everyone.
 */
export const supportRateLimiter = new RateLimiter(components.rateLimiter, {
	// Authenticated user message limit
	// Token bucket: 5-message burst for natural conversation, then 1 every 12s sustained
	supportMessage: {
		kind: 'token bucket',
		rate: 5,
		period: MINUTE,
		capacity: 5
	},

	// Visitor message limit, keyed per visitor (stricter to prevent abuse)
	// Token bucket: 3-message burst, then 1 every 20s sustained
	supportMessageAnon: {
		kind: 'token bucket',
		rate: 3,
		period: MINUTE,
		capacity: 3
	},

	// File uploads per account, keyed by user ID
	// Token bucket: 10-file burst for batch uploads, sustained 10/hour
	supportFileUpload: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 10
	},

	// File uploads per visitor, keyed by user ID, below the account limit
	supportFileUploadVisitor: {
		kind: 'token bucket',
		rate: 5,
		period: HOUR,
		capacity: 3
	},

	// File uploads of all visitors together, keyed ANONYMOUS_GLOBAL_RATE_LIMIT_KEY
	// Token bucket: 10-file burst, sustained 20/hour
	supportFileUploadAnon: {
		kind: 'token bucket',
		rate: 20,
		period: HOUR,
		capacity: 10
	},

	// Text-attachment preview reads (getAttachmentText) per account
	// Generous: previews are cheap and the file URL is already public.
	supportFilePreview: {
		kind: 'token bucket',
		rate: 120,
		period: HOUR,
		capacity: 30
	},

	// Preview reads per visitor, keyed by user ID, below the account limit
	supportFilePreviewVisitor: {
		kind: 'token bucket',
		rate: 30,
		period: HOUR,
		capacity: 10
	},

	// Preview reads of all visitors together, keyed ANONYMOUS_GLOBAL_RATE_LIMIT_KEY
	supportFilePreviewAnon: {
		kind: 'token bucket',
		rate: 120,
		period: HOUR,
		capacity: 30
	},

	// Global LLM call limit (cost protection)
	// Soft-fails when exceeded - saves explanatory message for user
	// Sharded for high throughput across all users
	globalLLM: {
		kind: 'fixed window',
		rate: 500,
		period: MINUTE,
		shards: 5
	},

	// Thread creation (createThread + getOrCreateWarmThread) per account or visitor
	// Token bucket: 5-thread burst, sustained 10/hour
	supportThreadCreate: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 5
	},

	// Thread creation of all visitors together, keyed ANONYMOUS_GLOBAL_RATE_LIMIT_KEY.
	// Sized for legitimate traffic: the marketing-page chatbar creates a warm
	// thread on the first keystroke of every NEW anonymous visitor, so this
	// gates the anon support entry point, not a rare secondary action. Thread
	// creation is a cheap DB insert; LLM cost is capped separately (globalLLM).
	// Token bucket: 30-thread burst, sustained 100/hour
	supportThreadCreateAnon: NEW_VISITOR_RATE,

	visitorSessionIssue: NEW_VISITOR_RATE
});
