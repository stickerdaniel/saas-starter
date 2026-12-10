import type { FunctionReturnType } from 'convex/server';
import type { api } from '@repo/backend/convex/_generated/api.js';
import { reopenAvailableAt } from '@repo/backend/confect/account/reopenCooldown.ts';
import { getConvexErrorCode } from '#lib/utils/convex-errors.js';

type CloseResult = FunctionReturnType<typeof api.account.closure.closeAccount>;
type ReopenResult = FunctionReturnType<typeof api.admin.mutations.reopenAccount>;

/** What an open close or reopen dialog shows after a refused attempt. */
export type Refusal =
	{ kind: 'subscription' } | { kind: 'too_early' } | { kind: 'message'; key: string };

const message = (key: string): Refusal => ({ kind: 'message', key });

export function closeRefusal(result: CloseResult): Refusal | null {
	if (result.success) return null;
	switch (result.code) {
		case 'ACTIVE_SUBSCRIPTION':
			return { kind: 'subscription' };
		case 'RATE_LIMITED':
			return message('admin.users.errors.close_rate_limited');
		case 'BILLING_UNAVAILABLE':
			return message('admin.users.errors.billing_unavailable');
	}
}

export function reopenRefusal(result: ReopenResult): Refusal | null {
	if (result.success) return null;
	switch (result.code) {
		case 'CLEANUP_PENDING':
			return message('admin.users.errors.cleanup_pending');
		case 'REOPEN_TOO_EARLY':
			return { kind: 'too_early' };
	}
}

const ADMIN_ERROR_KEYS: Record<string, string> = {
	ADMIN_ACCESS_REQUIRED: 'admin.users.errors.access_required',
	ADMIN_CANNOT_CHANGE_OWN_ROLE: 'admin.users.errors.cannot_change_own_role',
	ADMIN_USER_NOT_FOUND: 'admin.users.errors.user_not_found',
	ADMIN_LAST_ADMIN: 'admin.users.errors.last_admin',
	ADMIN_CANNOT_CLOSE_OWN_ACCOUNT: 'admin.users.errors.cannot_close_own_account',
	ADMIN_ACCOUNT_ALREADY_CLOSED: 'admin.users.errors.account_already_closed',
	ADMIN_ACCOUNT_NOT_CLOSED: 'admin.users.errors.account_not_closed',
	ADMIN_ORGANIZATION_OWNER_REQUIRED: 'admin.users.errors.organization_owner_required',
	ADMIN_IMPERSONATION_NOT_ALLOWED: 'admin.users.errors.impersonation_not_allowed'
};

/** The message key for an error an admin users action threw. */
export function adminErrorKey(error: unknown): string {
	// UnauthenticatedCodec encodes the bare string, so the payload carries no code.
	if (error !== null && typeof error === 'object' && 'data' in error) {
		if (error.data === 'Unauthenticated') return 'admin.users.errors.signed_out';
	}
	const code = getConvexErrorCode(error);
	return (code && ADMIN_ERROR_KEYS[code]) ?? 'admin.users.errors.unknown';
}

export const thrownRefusal = (error: unknown): Refusal => message(adminErrorKey(error));

/** The first moment the account can reopen, as date and time of day in the viewer's locale. */
export const formatReopenTime = (closedAt: number, lang: string) =>
	new Intl.DateTimeFormat(lang, {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	}).format(reopenAvailableAt(closedAt));

/** Better Auth lifts a ban only once `banExpires` is set and earlier than now. */
export const isBanActive = (
	user: { banned?: boolean | null; banExpires?: number | null },
	now: number
) => user.banned === true && !(user.banExpires && user.banExpires < now);
