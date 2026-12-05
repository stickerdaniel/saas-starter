import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { devNotice } from '../shared/dev/notice';
import databaseSchema from './_generated/schema';
import { ActionCtx, MutationCtx } from './_generated/services';
import auth from './auth.spec';
import { authContext, issuePasswordReset, onCreate, onDelete, onUpdate } from './authServer';
import {
	commitPasswordChange,
	completePasswordReset,
	revokeSessionBatch,
	revokeSessionTokenPage
} from './passwordCommit';
import { githubOAuth, googleOAuth } from './env';

export default GroupImpl.make(databaseSchema, auth).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, auth, 'getAvailableOAuthProviders', () =>
			Effect.gen(function* () {
				const providers = { google: googleOAuth.enabled, github: githubOAuth.enabled };
				yield* Effect.sync(() => {
					if (!providers.google) {
						devNotice({
							feature: 'Google sign-in',
							missing: ['AUTH_GOOGLE_ID', 'AUTH_GOOGLE_SECRET'],
							scope: 'convex'
						});
					}
					if (!providers.github) {
						devNotice({
							feature: 'GitHub sign-in',
							missing: ['AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET'],
							scope: 'convex'
						});
					}
				});
				return providers;
			})
		),
		FunctionImpl.make(databaseSchema, auth, 'issuePasswordReset', (request) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				yield* Effect.promise(() => issuePasswordReset(ctx, request));
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, auth, 'completePasswordReset', (args) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(async () =>
					completePasswordReset(ctx, (await authContext(ctx)).internalAdapter, args)
				);
			})
		),
		FunctionImpl.make(databaseSchema, auth, 'commitPasswordChange', (args) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(async () =>
					commitPasswordChange(ctx, (await authContext(ctx)).internalAdapter, args)
				);
			})
		),
		FunctionImpl.make(databaseSchema, auth, 'revokeSessions', (revocation) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() => revokeSessionBatch(ctx, revocation));
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, auth, 'revokeSessionTokens', (revocation) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() =>
					revokeSessionTokenPage(ctx, { ...revocation, sessionIds: [...revocation.sessionIds] })
				);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, auth, 'onCreate', onCreate),
		FunctionImpl.make(databaseSchema, auth, 'onDelete', onDelete),
		FunctionImpl.make(databaseSchema, auth, 'onUpdate', onUpdate)
	]),
	GroupImpl.finalize
);
