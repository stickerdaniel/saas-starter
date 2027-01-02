import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ActionCtx, MutationCtx } from './_generated/services';
import { revokeSessionBatch, revokeSessionTokenPage } from './account/sessionRevocation';
import auth from './auth.spec';
import { authContext, issuePasswordReset, onCreate, onDelete, onUpdate } from './authServer';
import { availableOAuthProviders } from './capabilities';
import { commitEmailChange, requestEmailChange } from './emailChange';
import { commitPasswordChange, completePasswordReset } from './passwordCommit';

export default GroupImpl.make(auth).pipe(
	Layer.provide([
		FunctionImpl.make(auth, 'getAvailableOAuthProviders', () =>
			Effect.gen(function* () {
				return yield* availableOAuthProviders;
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
