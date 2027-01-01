import { FunctionImpl, GroupImpl } from './_generated/server';
import type { BetterAuthOptions } from 'better-auth';
import { ConvexError } from 'convex/values';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as val from 'valibot';
import type { MutationCtx as ConvexMutationCtx } from '../convex/_generated/server';
import { passwordValidation } from '../shared/schemas/password';
import { callerSession } from './account/closure';
import { MutationCtx } from './_generated/services';
import { authComponent, createAuth, createAuthOptions } from './authServer';
import { credentialAccounts } from './credentialAccounts';
import RequireUserImpl from './middleware/RequireUser.impl';
import { CurrentUser } from './middleware/RequireUser.spec';
import password from './password.spec';
import { appRateLimiter } from './rateLimit';

const EXPECTED_SET_PASSWORD_CODES: ReadonlySet<string> = new Set([
	'PASSWORD_ALREADY_SET',
	'PASSWORD_TOO_SHORT',
	'PASSWORD_TOO_LONG'
]);

const BetterAuthRejection = Schema.Struct({ body: Schema.Struct({ code: Schema.String }) });

const betterAuthErrorCode = (error: unknown) =>
	Option.match(Schema.decodeUnknownOption(BetterAuthRejection)(error), {
		onNone: () => 'SET_PASSWORD_FAILED',
		onSome: ({ body }) => body.code
	});

/** Better Auth's `freshAge` in seconds when the options leave it unset. */
const DEFAULT_FRESH_AGE = 86_400;

/** Refuses a missing, expired, impersonation or stale session of the caller. */
const sessionRefusal = async (ctx: ConvexMutationCtx, userId: string) => {
	const session = await callerSession(ctx);
	const now = Date.now();
	if (!session || session.userId !== userId || session.expiresAt <= now) {
		return 'SESSION_NOT_FRESH' as const;
	}
	if (session.impersonatedBy) return 'IMPERSONATION_NOT_ALLOWED' as const;
	const options: BetterAuthOptions = createAuthOptions(ctx);
	const freshAge = options.session?.freshAge ?? DEFAULT_FRESH_AGE;
	if (freshAge !== 0 && now - session.createdAt >= freshAge * 1000) {
		return 'SESSION_NOT_FRESH' as const;
	}
	return null;
};

export default GroupImpl.make(password).pipe(
	Layer.provide([
		FunctionImpl.make(password, 'setFirst', ({ newPassword }) =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const refused = yield* Effect.promise(() => sessionRefusal(ctx, userId));
				if (refused) return { ok: false, code: refused };

				const { auth, headers } = yield* Effect.promise(() =>
					authComponent.getAuth(createAuth, ctx)
				);
				const authCtx = yield* Effect.promise(() => auth.$context);
				if (!val.safeParse(passwordValidation, newPassword).success) {
					return { ok: false, code: 'PASSWORD_TOO_WEAK' };
				}
				if (newPassword.length > authCtx.password.config.maxPasswordLength) {
					return { ok: false, code: 'PASSWORD_TOO_LONG' };
				}

				const credentials = yield* Effect.promise(() => credentialAccounts(ctx, userId));
				if (credentials.some((account) => account.password)) {
					return { ok: false, code: 'PASSWORD_ALREADY_SET' };
				}
				if (credentials.length > 0) {
					return { ok: false, code: 'CREDENTIAL_ACCOUNT_UNUSABLE' };
				}

				const status = yield* Effect.promise(() =>
					appRateLimiter.limit(ctx, 'setPassword', { key: userId })
				);
				if (!status.ok) {
					return { ok: false, code: 'RATE_LIMITED', retryAfter: status.retryAfter };
				}

				return yield* Effect.tryPromise({
					try: () => auth.api.setPassword({ body: { newPassword }, headers }),
					catch: betterAuthErrorCode
				}).pipe(
					Effect.as({ ok: true }),
					Effect.catch((code) =>
						EXPECTED_SET_PASSWORD_CODES.has(code)
							? Effect.succeed({ ok: false, code })
							: Effect.die(new ConvexError({ code }))
					)
				);
			})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
