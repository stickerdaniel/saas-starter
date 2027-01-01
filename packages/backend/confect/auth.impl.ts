import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { devNotice } from '../shared/dev/notice';
import { ActionCtx, MutationCtx } from './_generated/services';
import { revokeSessionBatch, revokeSessionTokenPage } from './account/sessionRevocation';
import auth from './auth.spec';
import { authContext, issuePasswordReset, onCreate, onDelete, onUpdate } from './authServer';
import { commitEmailChange, requestEmailChange } from './emailChange';
import { commitPasswordChange, completePasswordReset } from './passwordCommit';
import { githubOAuth, googleOAuth } from './env';

export default GroupImpl.make(auth).pipe(
	Layer.provide([
		FunctionImpl.make(auth, 'getAvailableOAuthProviders', () =>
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
		FunctionImpl.make(auth, 'issuePasswordReset', (request) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				yield* Effect.promise(() => issuePasswordReset(ctx, request));
				return null;
			})
		),
		FunctionImpl.make(auth, 'completePasswordReset', (args) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(async () =>
					completePasswordReset(ctx, (await authContext(ctx)).internalAdapter, args)
				);
			})
		),
		FunctionImpl.make(auth, 'commitPasswordChange', (args) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(async () =>
					commitPasswordChange(ctx, (await authContext(ctx)).internalAdapter, args)
				);
			})
		),
		FunctionImpl.make(auth, 'requestEmailChange', (args) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(async () =>
					requestEmailChange(ctx, (await authContext(ctx)).internalAdapter, args)
				);
			})
		),
		FunctionImpl.make(auth, 'commitEmailChange', (args) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(async () =>
					commitEmailChange(ctx, (await authContext(ctx)).internalAdapter, args)
				);
			})
		),
		FunctionImpl.make(auth, 'revokeSessions', (revocation) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() => revokeSessionBatch(ctx, revocation));
				return null;
			})
		),
		FunctionImpl.make(auth, 'revokeSessionTokens', (revocation) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() =>
					revokeSessionTokenPage(ctx, { ...revocation, sessionIds: [...revocation.sessionIds] })
				);
				return null;
			})
		),
		FunctionImpl.make(auth, 'onCreate', onCreate),
		FunctionImpl.make(auth, 'onDelete', onDelete),
		FunctionImpl.make(auth, 'onUpdate', onUpdate)
	]),
	GroupImpl.finalize
);
