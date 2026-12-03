import * as Effect from 'effect/Effect';
import { components } from '../../../convex/_generated/api';
import type { MutationCtx as ConvexMutationCtx } from '../../../convex/_generated/server';
import { isEmailAddress } from '../../../effect/schema';
import { MutationCtx } from '../../_generated/services';
import { NotificationPreferenceRefusal } from '../../errorCodecs';
import {
	NOTIFICATION_EMAIL_ALREADY_EXISTS,
	NOTIFICATION_PREFERENCE_ERROR_CODES,
	type NotificationPreferenceErrorCode
} from './errors';
import { adminRecipientsAt, customRecipientsAt, syncAdminPreferences } from './helpers';
import type { PreferenceBatchArgsSchema, PreferenceToggleArgsSchema } from './schemas';

const MAX_PREFERENCE_BATCH_SIZE = 50;

const withCtx = <A>(run: (ctx: ConvexMutationCtx) => Promise<A>) =>
	MutationCtx.use((ctx) => Effect.promise(() => run(ctx)));

const refuse = (code: NotificationPreferenceErrorCode) =>
	Effect.fail(new NotificationPreferenceRefusal({ code }));

const findByEmail = (email: string) =>
	withCtx((ctx) =>
		ctx.db
			.query('adminNotificationPreferences')
			.withIndex('by_email', (q) => q.eq('email', email))
			.first()
	);

const togglablePreference = (email: string) =>
	Effect.gen(function* () {
		const active = yield* withCtx(async (ctx) => [
			...(await adminRecipientsAt(ctx, email).take(2)),
			...(await customRecipientsAt(ctx, email).take(2))
		]);
		if (active.length > 1) {
			return yield* Effect.die(
				new Error('More than one active notification recipient has this email')
			);
		}
		if (active[0]) return active[0];
		return yield* refuse(
			(yield* findByEmail(email))
				? NOTIFICATION_PREFERENCE_ERROR_CODES.dormant
				: NOTIFICATION_PREFERENCE_ERROR_CODES.notFound
		);
	});

const nextUpdatedAt = (prefs: ReadonlyArray<{ updatedAt: number }>) =>
	Math.max(Date.now(), ...prefs.map((pref) => pref.updatedAt + 1));

export const updateOnePreference = ({
	email,
	field,
	value
}: typeof PreferenceToggleArgsSchema.Type) =>
	Effect.gen(function* () {
		const pref = yield* togglablePreference(email);
		const updatedAt = nextUpdatedAt([pref]);
		yield* withCtx((ctx) =>
			ctx.db.patch('adminNotificationPreferences', pref._id, { [field]: value, updatedAt })
		);
		return updatedAt;
	});

export const updateManyPreferences = ({
	emails,
	field,
	value
}: typeof PreferenceBatchArgsSchema.Type) =>
	Effect.gen(function* () {
		if (
			emails.length === 0 ||
			emails.length > MAX_PREFERENCE_BATCH_SIZE ||
			new Set(emails).size !== emails.length
		) {
			return yield* refuse(NOTIFICATION_PREFERENCE_ERROR_CODES.invalidBatch);
		}
		const prefs = yield* Effect.forEach(emails, togglablePreference, { concurrency: 'unbounded' });
		const updatedAt = nextUpdatedAt(prefs);
		yield* withCtx(async (ctx) => {
			for (const pref of prefs) {
				await ctx.db.patch('adminNotificationPreferences', pref._id, {
					[field]: value,
					updatedAt
				});
			}
		});
		return updatedAt;
	});

export const addCustomRecipient = (rawEmail: string) =>
	Effect.gen(function* () {
		const email = rawEmail.toLowerCase().trim();
		if (!isEmailAddress(email)) {
			return yield* refuse(NOTIFICATION_PREFERENCE_ERROR_CODES.invalidEmail);
		}
		if (yield* findByEmail(email)) return yield* refuse(NOTIFICATION_EMAIL_ALREADY_EXISTS);
		const now = Date.now();
		yield* withCtx((ctx) =>
			ctx.db.insert('adminNotificationPreferences', {
				email,
				userId: undefined,
				isAdminUser: false,
				notifyNewSupportTickets: true,
				notifyUserReplies: true,
				notifyNewSignups: true,
				notifyNewCustomers: true,
				notifyCancellations: true,
				createdAt: now,
				updatedAt: now
			})
		);
		return null;
	});

export const removeCustomRecipient = (rawEmail: string) =>
	Effect.gen(function* () {
		const email = rawEmail.toLowerCase().trim();
		const custom = yield* withCtx((ctx) => customRecipientsAt(ctx, email).first());
		if (custom) {
			yield* withCtx((ctx) => ctx.db.delete('adminNotificationPreferences', custom._id));
			return null;
		}
		return yield* refuse(
			(yield* findByEmail(email))
				? NOTIFICATION_PREFERENCE_ERROR_CODES.adminRecipientRequired
				: NOTIFICATION_PREFERENCE_ERROR_CODES.emailNotFound
		);
	});

export const syncAllAdmins = withCtx(async (ctx) => {
	const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
		model: 'user',
		where: [{ field: 'role', operator: 'eq', value: 'admin' }],
		paginationOpts: { cursor: null, numItems: 1000 }
	});

	const admins = result.page as Array<{ _id: string; email: string }>;

	let synced = 0;
	let skipped = 0;

	for (const admin of admins) {
		const existing = await ctx.db
			.query('adminNotificationPreferences')
			.withIndex('by_user', (q) => q.eq('userId', admin._id))
			.first();

		if (existing) {
			skipped++;
			continue;
		}

		await syncAdminPreferences(ctx, { userId: admin._id, email: admin.email });
		synced++;
	}

	console.log(`Synced ${synced} admins, skipped ${skipped} (already existed)`);
	return { synced, skipped };
});
