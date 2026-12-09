import * as Effect from 'effect/Effect';
import * as Struct from 'effect/Struct';
import { components } from '../convex/_generated/api';
import type { Doc } from '../convex/_generated/dataModel';
import type { MutationCtx } from '../convex/_generated/server';
import { readSeedUser, type SeedUser } from '../convex-components/betterAuth/seedUser';
import { isClosed } from './account/lifecycle';
import {
	isPreviewAdminEmail,
	PREVIEW_ADMIN_MUTED_PREFERENCES,
	syncAdminPreferences
} from './admin/notificationPreferences/helpers';
import { createAuth } from './authServer';

type SeededAdmin = {
	readonly email: string;
	readonly password: string;
	readonly name: string;
	readonly label: string;
};

const findUserByEmail = (ctx: MutationCtx, email: string) =>
	Effect.promise(() =>
		ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: 'email', operator: 'eq', value: email }]
		})
	).pipe(Effect.map(readSeedUser));

const mutedInSync = (row: Doc<'adminNotificationPreferences'>) =>
	Struct.keys(PREVIEW_ADMIN_MUTED_PREFERENCES).every(
		(key) => row[key] === PREVIEW_ADMIN_MUTED_PREFERENCES[key]
	);

const preferencesInSync = (ctx: MutationCtx, user: SeedUser, email: string) =>
	Effect.promise(() =>
		ctx.db
			.query('adminNotificationPreferences')
			.withIndex('by_user', (q) => q.eq('userId', user._id))
			.first()
	).pipe(
		Effect.map((row) =>
			isClosed(user)
				? row === null || !row.isAdminUser
				: row !== null &&
					row.email === email &&
					row.isAdminUser &&
					(!isPreviewAdminEmail(email) || mutedInSync(row))
		)
	);

export const ensureSeededAdmin = (
	ctx: MutationCtx,
	{ email, password, name, label }: SeededAdmin
) =>
	Effect.gen(function* () {
		const existing = yield* findUserByEmail(ctx, email);
		const created = existing === null;
		if (created) {
			yield* Effect.promise(() =>
				createAuth(ctx).api.createUser({ body: { email, password, name, role: 'admin' } })
			);
		}
		const user = existing ?? (yield* findUserByEmail(ctx, email));
		if (!user) {
			return yield* Effect.die(new Error(`Failed to create or find ${label}: ${email}`));
		}

		const updatedRole = user.role !== 'admin';
		const updatedVerification = user.emailVerified !== true;
		if (updatedRole || updatedVerification) {
			yield* Effect.promise(() =>
				ctx.runMutation(components.betterAuth.adapter.updateOne, {
					input: {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: user._id }],
						update: {
							...(updatedRole ? { role: 'admin' } : {}),
							...(updatedVerification ? { emailVerified: true } : {})
						}
					}
				})
			);
		}

		if (!(yield* preferencesInSync(ctx, user, email))) {
			yield* Effect.promise(() => syncAdminPreferences(ctx, { userId: user._id, email }));
		}

		return {
			created,
			updatedRole,
			updatedVerification,
			skipped: !created && !updatedRole && !updatedVerification
		};
	});
