import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { components } from '../../convex/_generated/api';
import { isClosed } from '../account/lifecycle';
import { QueryCtx } from '../_generated/services';
import access from './access.spec';
import { readActiveToken } from './accessToken';

export default GroupImpl.make(access).pipe(
	Layer.provide(
		FunctionImpl.make(access, 'verify', ({ token, audiences }) =>
			Effect.gen(function* () {
				const ctx = yield* QueryCtx;
				const active = yield* Effect.promise(() => readActiveToken(ctx, token));
				if (active === null) return null;
				const { userId, clientId, grant } = active;
				const audience = audiences.find((candidate) => active.resources.includes(candidate));
				if (audience === undefined) return null;
				const consent = yield* Effect.promise(() =>
					ctx.runQuery(components.betterAuth.adapter.findOne, {
						model: 'oauthConsent',
						where: [
							{ field: 'clientId', operator: 'eq', value: clientId },
							{ field: 'referenceId', operator: 'eq', value: grant },
							{ field: 'userId', operator: 'eq', value: userId }
						],
						select: ['scopes']
					})
				);
				if (consent === null) return null;
				const user = yield* Effect.promise(() =>
					ctx.runQuery(components.betterAuth.adapter.findOne, {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: userId }],
						select: ['_id', 'banned', 'closedAt']
					})
				);
				if (user === null || user.banned === true || isClosed(user)) return null;
				const use = yield* Effect.promise(() =>
					ctx.db
						.query('oauthConnectionUses')
						.withIndex('by_userId_and_clientId', (q) =>
							q.eq('userId', userId).eq('clientId', clientId)
						)
						.unique()
				);
				const ceiling = new Set<string>(consent.scopes);
				return {
					userId,
					clientId,
					scopes: active.scopes.filter((scope) => ceiling.has(scope)),
					expiresAt: Math.floor(active.expiresAt / 1000) * 1000,
					grant,
					audience,
					useRecordedAt: use?.grant === grant ? use.lastUsedAt : null
				};
			})
		)
	),
	GroupImpl.finalize
);
