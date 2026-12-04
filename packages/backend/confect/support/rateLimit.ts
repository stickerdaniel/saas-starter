import { RateLimiter, MINUTE, HOUR } from '@convex-dev/rate-limiter';
import { components } from '../../convex/_generated/api';

/**
 * Key of the shared bucket every anonymous caller draws from. Anonymous IDs
 * are client-generated and spoofable, so a per-ID key would be trivially
 * bypassed. The saturation alert (rateLimitAlerts.ts) samples this key.
 */
export const ANONYMOUS_GLOBAL_RATE_LIMIT_KEY = 'anonymous-global';

const NEW_VISITOR_RATE = {
	kind: 'token bucket',
	rate: 100,
	period: HOUR,
	capacity: 30
} as const;

/**
 * Rate limiter for customer support agent
 *
 * Prevents abuse of the AI support agent by limiting:
 * - Per-user message frequency (authenticated vs anonymous)
 * - Per-user file upload frequency (authenticated vs anonymous)
 * - Global LLM calls for cost protection
 *
 * Rate limit keying strategy:
 * - Authenticated users: keyed by server-verified user ID
 * - Anonymous messages: keyed by anonymous user ID (fallback: thread ID)
 * - Anonymous uploads: shared global bucket (client IDs are spoofable)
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

	// Anonymous user message limit (stricter to prevent abuse)
	// Token bucket: 3-message burst, then 1 every 20s sustained
	supportMessageAnon: {
		kind: 'token bucket',
		rate: 3,
		period: MINUTE,
		capacity: 3
	},

	// Authenticated user file upload limit
	// Token bucket: 10-file burst for batch uploads, sustained 10/hour
	supportFileUpload: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 10
	},

	// Anonymous file upload limit — GLOBAL shared bucket (not per-user)
	// Anonymous IDs are client-generated and spoofable, so all anonymous
	// uploads share one bucket keyed ANONYMOUS_GLOBAL_RATE_LIMIT_KEY in files.ts
	// Token bucket: 10-file burst, sustained 20/hour
	supportFileUploadAnon: {
		kind: 'token bucket',
		rate: 20,
		period: HOUR,
		capacity: 10
	},

	// Authenticated text-attachment preview reads (getAttachmentText)
	// Generous: previews are cheap and the file URL is already public.
	supportFilePreview: {
		kind: 'token bucket',
		rate: 120,
		period: HOUR,
		capacity: 30
	},

	// Anonymous preview reads — GLOBAL shared bucket (spoofable client IDs)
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

	// Authenticated thread creation (createThread + getOrCreateWarmThread)
	// Token bucket: 5-thread burst, sustained 10/hour
	supportThreadCreate: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 5
	},

	// Anonymous thread creation — GLOBAL shared bucket (spoofable client IDs).
	// Sized for legitimate traffic: the marketing-page chatbar creates a warm
	// thread on the first keystroke of every NEW anonymous visitor, so this
	// gates the anon support entry point, not a rare secondary action. Thread
	// creation is a cheap DB insert; LLM cost is capped separately (globalLLM).
	// Token bucket: 30-thread burst, sustained 100/hour
	supportThreadCreateAnon: NEW_VISITOR_RATE,

	visitorSessionIssue: NEW_VISITOR_RATE
});
