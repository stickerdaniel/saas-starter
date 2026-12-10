import { RateLimiter, MINUTE, HOUR } from '@convex-dev/rate-limiter';
import { components } from '../convex/_generated/api';

export const BILLING_OUTAGE_LIMITS = {
	aiChatRepliesPerAccount: 5,
	aiChatRepliesPerDeployment: 200,
	communityPostsPerAccount: 10
} as const;

export const billingOutageWindow = (rate: number) =>
	({ kind: 'fixed window', rate, period: HOUR, capacity: rate, start: 0, shards: 1 }) as const;

/**
 * Rate limiter for top-level app mutations (community chat, profile image).
 *
 * Per-user limits keyed by the authenticated user ID.
 */
export const appRateLimiter = new RateLimiter(components.rateLimiter, {
	// Per-user community chat message rate
	// Token bucket: 5-message burst, then 1 every 12s sustained
	communityMessage: {
		kind: 'token bucket',
		rate: 5,
		period: MINUTE,
		capacity: 5
	},

	// Per-user profile image uploads
	// Token bucket: 10-upload burst, sustained 10/hour
	profileImageUpload: {
		kind: 'token bucket',
		rate: 10,
		period: HOUR,
		capacity: 10
	},

	// Per-user first-password setup.
	// Deliberately tight: setting a first password is a once-per-account action,
	// and the call hashes the candidate with scrypt before it can reject it, so an
	// unthrottled caller turns a public mutation into a CPU sink.
	setPassword: {
		kind: 'token bucket',
		rate: 5,
		period: HOUR,
		capacity: 5
	},

	// Account closures per acting admin. The action reads billing before it commits.
	closeAccount: {
		kind: 'token bucket',
		rate: 5,
		period: HOUR,
		capacity: 5
	},

	// Organization invitation emails per recipient address, new and resent alike.
	organizationInvitationEmail: {
		kind: 'token bucket',
		rate: 5,
		period: HOUR,
		capacity: 5
	},

	// Organization invitation emails per inviting user, across all recipients.
	organizationInvitationSender: {
		kind: 'token bucket',
		rate: 20,
		period: HOUR,
		capacity: 20
	},

	oauthClientRegistration: {
		kind: 'fixed window',
		rate: 60,
		period: HOUR,
		start: 0
	},

	communityOutageAllowance: billingOutageWindow(BILLING_OUTAGE_LIMITS.communityPostsPerAccount)
});
