/**
 * Admin Notification Preferences Helpers
 *
 * Plain mutation-context helpers shared by Better Auth triggers (auth.ts),
 * admin role management (admin/mutations.ts), and the dev seeders.
 *
 * Lives in its own file so auth.ts reads it without importing
 * notificationPreferences/mutations.ts. Same pattern as
 * incrementCounter in admin/counters.ts.
 */

import { components } from '../../../convex/_generated/api';
import type { Doc } from '../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../convex/_generated/server';
import { isClosed } from '../../account/lifecycle';

export const PREVIEW_ADMIN_EMAIL = 'admin@preview.dev';

export const PREVIEW_ADMIN_MUTED_PREFERENCES = {
	notifyNewSupportTickets: false,
	notifyUserReplies: false,
	notifyNewSignups: false,
	notifyNewCustomers: false,
	notifyCancellations: false
} as const satisfies Partial<Doc<'adminNotificationPreferences'>>;

function normalizeNotificationEmail(email: string): string {
	return email.trim().toLowerCase();
}

export function isPreviewAdminEmail(email: string): boolean {
	return normalizeNotificationEmail(email) === PREVIEW_ADMIN_EMAIL;
}

export const adminRecipientsAt = (ctx: MutationCtx, email: string) =>
	ctx.db
		.query('adminNotificationPreferences')
		.withIndex('by_email_and_isAdminUser_and_userId', (q) =>
			q.eq('email', email).eq('isAdminUser', true)
		);

export const customRecipientsAt = (ctx: MutationCtx, email: string) =>
	ctx.db
		.query('adminNotificationPreferences')
		.withIndex('by_email_and_isAdminUser_and_userId', (q) =>
			q.eq('email', email).eq('isAdminUser', false).eq('userId', undefined)
		);

export const nextUpdatedAt = (prefs: ReadonlyArray<{ updatedAt: number }>) =>
	Math.max(Date.now(), ...prefs.map((pref) => pref.updatedAt + 1));

/**
 * Upsert admin notification preferences
 *
 * Called by auth triggers and admin role management utilities when:
 * - User is promoted to admin (setUserRole, seedFirstAdmin)
 * - Admin's email changes
 * - User signs up as admin (rare)
 *
 * If preference exists: updates isAdminUser=true and email, merging a custom
 *   recipient that already holds the new email unless another admin's row
 *   is at that email
 * If not exists: creates with the identity's notification defaults
 * Preview admins keep the admin role marker but never receive email
 */
export async function syncAdminPreferences(
	ctx: MutationCtx,
	args: { userId: string; email: string }
): Promise<void> {
	const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [{ field: '_id', operator: 'eq', value: args.userId }],
		select: ['closedAt']
	});
	if (user !== null && isClosed(user))
		return await deactivateAdminPreferencesHelper(ctx, args.userId);
	const now = Date.now();
	const email = normalizeNotificationEmail(args.email);
	const receivesAdminNotifications = !isPreviewAdminEmail(email);
	const previewAdminPatch = receivesAdminNotifications ? {} : PREVIEW_ADMIN_MUTED_PREFERENCES;

	// Check if preference already exists for this user
	const existing = await ctx.db
		.query('adminNotificationPreferences')
		.withIndex('by_user', (q) => q.eq('userId', args.userId))
		.first();

	if (existing) {
		// A new email that is already a custom recipient merges into the admin row,
		// which takes over the custom recipient's toggles. With another admin's row
		// at that email, the custom recipient stays and the admin row keeps its own.
		const customRecipient =
			existing.email === email || (await adminRecipientsAt(ctx, email).first())
				? null
				: await customRecipientsAt(ctx, email).first();
		if (customRecipient) {
			await ctx.db.delete('adminNotificationPreferences', customRecipient._id);
		}

		// Reactivate and update email if changed
		await ctx.db.patch('adminNotificationPreferences', existing._id, {
			email,
			isAdminUser: true,
			...(customRecipient && {
				notifyNewSupportTickets: customRecipient.notifyNewSupportTickets,
				notifyUserReplies: customRecipient.notifyUserReplies,
				notifyNewSignups: customRecipient.notifyNewSignups,
				notifyNewCustomers: customRecipient.notifyNewCustomers,
				notifyCancellations: customRecipient.notifyCancellations
			}),
			...previewAdminPatch,
			updatedAt: nextUpdatedAt(customRecipient ? [existing, customRecipient] : [existing])
		});
	} else {
		const owner = await adminRecipientsAt(ctx, email).first();
		const claimable =
			owner && receivesAdminNotifications
				? null
				: (owner ?? (await customRecipientsAt(ctx, email).first()));

		if (claimable) {
			await ctx.db.patch('adminNotificationPreferences', claimable._id, {
				userId: args.userId,
				isAdminUser: true,
				...previewAdminPatch,
				updatedAt: nextUpdatedAt([claimable])
			});
		} else if (!owner) {
			await ctx.db.insert('adminNotificationPreferences', {
				email,
				userId: args.userId,
				isAdminUser: true,
				notifyNewSupportTickets: receivesAdminNotifications,
				notifyUserReplies: receivesAdminNotifications,
				notifyNewSignups: receivesAdminNotifications,
				notifyNewCustomers: receivesAdminNotifications,
				notifyCancellations: receivesAdminNotifications,
				createdAt: now,
				updatedAt: now
			});
		} else {
			console.warn(
				`[syncAdminPreferences] Email collision detected: ` +
					`email=${email} already belongs to userId=${owner.userId} ` +
					`but attempting to assign to userId=${args.userId}. Skipping update.`
			);
		}
	}
}

/**
 * Deactivate admin notification preferences
 *
 * Called by auth trigger and setUserRole when an admin is demoted.
 * Sets isAdminUser=false but keeps the record for potential re-promotion.
 */
export async function deactivateAdminPreferencesHelper(
	ctx: MutationCtx,
	userId: string
): Promise<void> {
	const existing = await ctx.db
		.query('adminNotificationPreferences')
		.withIndex('by_user', (q) => q.eq('userId', userId))
		.first();

	if (existing) {
		await ctx.db.patch('adminNotificationPreferences', existing._id, {
			isAdminUser: false,
			updatedAt: nextUpdatedAt([existing])
		});
	}
}
