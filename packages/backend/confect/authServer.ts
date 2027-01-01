import { createClient, type GenericCtx, type AuthFunctions } from '@convex-dev/better-auth';
import { requireRunMutationCtx } from '@convex-dev/better-auth/utils';
import { convex } from '@convex-dev/better-auth/plugins';
import { components, internal } from '../convex/_generated/api';
import type { DataModel } from '../convex/_generated/dataModel';
import type { GenericActionCtx, GenericMutationCtx } from 'convex/server';
import { ConvexError } from 'convex/values';
import { passkey } from '@better-auth/passkey';
import { admin } from 'better-auth/plugins/admin';
import { anonymous } from 'better-auth/plugins/anonymous';
import { organization } from 'better-auth/plugins/organization';
import {
	betterAuth,
	type AuthContext,
	type BetterAuthOptions,
	type BetterAuthPlugin,
	type GenericEndpointContext
} from 'better-auth';
import {
	APIError,
	changeEmail,
	createAuthEndpoint,
	createAuthMiddleware,
	getOAuthState,
	getSessionFromCtx,
	requestPasswordReset
} from 'better-auth/api';
import * as val from 'valibot';
import { asOAuthError, assertConsentIsCurrent, assertRefreshHasGrant } from './oauth/grants';
import {
	admitOwnedRow,
	admitSession,
	assertIdentityUnchangedWhileClosed,
	isClosed,
	lifecycleGuardedAdapter,
	resolveCaller
} from './account/lifecycle';
import { createOAuthProvider, mcpAccess } from './oauth/provider';
import { DISABLED_ORGANIZATION_PATHS } from './organizations/httpPaths';
import { startMembership } from './organizations/activeOrganization';
import { organizationOptions } from './organizations/options';
import { ensureOrganization } from './organizations/provisioning';
import { organizationStartPreference } from './organizations/startPreference';
import { eraseOrganizationMemberships } from './organizations/userDeletion';
import { hashPassword, verifyPassword } from './passwordHash';
import { appRateLimiter } from './rateLimit';
import { supportRateLimiter } from './support/rateLimit';
import authSchema from '../convex-components/betterAuth/schema';
import authConfig from './auth';
import { requireEmailConfiguration, requireEnv, googleOAuth, githubOAuth } from './env';
import {
	FOUNDER_FEEDBACK_DEDUPE_KEY,
	FOUNDER_WELCOME_DELAY_MS,
	getFounderFeedbackDelay,
	isTestEmail
} from './emails/helpers';
import {
	CONTACT_SETTING_KEY,
	readAdminSetting,
	readFounderEmailActiveSince
} from './emails/founderEmailConfig';
import { startFounderEmailErasure } from './emails/founderEmailErasure';
import { eraseAccountActivity, recordSessionActivity } from './admin/accountActivity';
import { incrementCounter } from './admin/counters';
import { DISABLED_ADMIN_PATHS } from './admin/adminHttpPaths';
import {
	syncAdminPreferences,
	deactivateAdminPreferencesHelper
} from './admin/notificationPreferences/helpers';
import { startJourneyErasure } from './admin/journey/erasure';
import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';
import { SUPPORTED_LANGUAGES } from '@repo/product-config/src/i18n/languages.ts';
import { TOUR_IDS } from './schemas/productTours';
import { isVisitor } from './utils/visitor';
import { passwordCommit } from './passwordCommit';

// Triggers need the internal auth functions
const authFunctions: AuthFunctions = internal.auth;

// Better Auth mints verification tokens with a one-hour lifetime unless
// `emailVerification.expiresIn` says otherwise
// (better-auth/dist/api/routes/email-verification.mjs, `expiresIn = 3600`).
// Both the token and the sentence in the email read this, so the copy cannot
// promise a window the token does not have.
const VERIFICATION_EXPIRY_MINUTES = 60;

const VISITOR_SESSION_SECONDS = 180 * 24 * 60 * 60;

const LOCALE_CODES = SUPPORTED_LANGUAGES.map((language) => language.code);

type SignupMethod = 'Email' | 'Google' | 'GitHub';

type SignupNotificationUser = {
	_id: string;
	name?: string | null;
	email: string;
	createdAt: number;
};

type SendResetPasswordArgs = Parameters<
	NonNullable<NonNullable<BetterAuthOptions['emailAndPassword']>['sendResetPassword']>
>[0];

type SendVerificationEmailArgs = Parameters<
	NonNullable<NonNullable<BetterAuthOptions['emailVerification']>['sendVerificationEmail']>
>[0];

type SendEmailChangeArgs = Parameters<
	NonNullable<
		NonNullable<
			NonNullable<BetterAuthOptions['user']>['changeEmail']
		>['sendChangeEmailConfirmation']
	>
>[0];

function requireAuthUserEmail(
	user: { email?: string | null },
	context: 'reset password email' | 'verification email' | 'email change approval'
): string {
	const email = user.email?.trim();
	if (!email) {
		throw new Error(`Better Auth attempted to send ${context} without a user email`);
	}
	return email;
}

function isLocalSeededAdmin(user: { email: string }): boolean {
	const localSeededAdminEmail = process.env.LOCAL_SEEDED_ADMIN_EMAIL?.trim().toLowerCase();
	return (
		process.env.LOCAL_CONVEX_DEV === 'true' &&
		!!localSeededAdminEmail &&
		user.email.toLowerCase() === localSeededAdminEmail
	);
}

const detectSignupMethod = async (
	ctx: GenericMutationCtx<DataModel>,
	userId: string
): Promise<SignupMethod> => {
	const accountResult = await ctx.runQuery(components.betterAuth.adapter.findMany, {
		model: 'account',
		paginationOpts: { cursor: null, numItems: 1 },
		where: [{ field: 'userId', operator: 'eq', value: userId }],
		select: ['providerId']
	});
	const account = accountResult.page[0];
	return account?.providerId === 'google'
		? 'Google'
		: account?.providerId === 'github'
			? 'GitHub'
			: 'Email';
};

const formatSignupTime = (timestamp: number): string => {
	return new Date(timestamp).toLocaleString('en-US', {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		hour12: true
	});
};

const scheduleNewUserSignupNotification = async (
	ctx: GenericMutationCtx<DataModel>,
	user: SignupNotificationUser
): Promise<void> => {
	const signupMethod = await detectSignupMethod(ctx, user._id);
	const signupTime = formatSignupTime(user.createdAt);

	await ctx.scheduler.runAfter(0, internal.emails.send.sendNewUserSignupNotification, {
		userName: user.name ?? undefined,
		userEmail: user.email,
		signupMethod,
		signupTime
	});
};

// The local schema carries the admin plugin fields (role, banned, and others)
const authClient = createClient<DataModel, typeof authSchema>(components.betterAuth, {
	local: {
		schema: authSchema
	},
	authFunctions,
	triggers: {
		user: {
			/**
			 * Notification scheduling stays unwrapped: the scheduler and query cannot
			 * fail for data created in the same transaction. The preference sync is
			 * wrapped, because it writes another table with more failure modes.
			 */
			onCreate: async (ctx, user) => {
				if (isVisitor(user)) return;
				await ensureOrganization(ctx, user);
				const seededLocalAdmin = isLocalSeededAdmin(user);

				await incrementCounter(ctx, 'totalUsers', 1);
				if (user.role === 'admin') {
					await incrementCounter(ctx, 'adminCount', 1);
				}
				if (user.banned === true) {
					await incrementCounter(ctx, 'bannedCount', 1);
				}

				// Only an already verified user, such as an OAuth signup, is announced
				// right away
				if (user.emailVerified && !seededLocalAdmin) {
					await scheduleNewUserSignupNotification(ctx, user);
				}

				// Seeding can create an admin. A failed preference sync does not block the
				// signup.
				if (user.role === 'admin') {
					try {
						await syncAdminPreferences(ctx, { userId: user._id, email: user.email });
					} catch {
						console.error({ code: 'admin_preferences_create_failed', userId: user._id });
					}
				}

				// Local seeded admin should not enqueue email-dependent onboarding jobs.
				// Each founder email gets a row only while it is on: the welcome while a
				// contact person is set, the feedback email while its switch is on too.
				if (
					!seededLocalAdmin &&
					(await readFounderEmailActiveSince(ctx.db, 'feedback')) !== undefined
				) {
					// Founder feedback email: 48 hours after signup (OAuth) or after
					// verification (email/password); the send skips anyone who paid.
					const sendId = await ctx.db.insert('founderEmailSends', {
						userId: user._id,
						email: 'feedback',
						dedupeKey: FOUNDER_FEEDBACK_DEDUPE_KEY,
						recipientEmail: user.email,
						status: user.emailVerified ? 'scheduled' : 'pending_verification',
						createdAt: Date.now()
					});
					if (user.emailVerified) {
						const scheduledFnId = await ctx.scheduler.runAfter(
							getFounderFeedbackDelay(),
							internal.emails.founderEmails.sendFounderFeedbackEmail,
							{ sendId }
						);
						await ctx.db.patch('founderEmailSends', sendId, { scheduledFnId });
					}
				}

				if (!seededLocalAdmin && (await readAdminSetting(ctx.db, CONTACT_SETTING_KEY))) {
					if (user.emailVerified) {
						// OAuth signup: send 30 minutes after signup
						const id = await ctx.db.insert('founderWelcomeEmails', {
							userId: user._id,
							signupEmail: user.email,
							status: 'scheduled',
							createdAt: Date.now()
						});
						const scheduledFnId = await ctx.scheduler.runAfter(
							FOUNDER_WELCOME_DELAY_MS,
							internal.emails.send.sendFounderWelcomeEmail,
							{ founderWelcomeId: id }
						);
						await ctx.db.patch('founderWelcomeEmails', id, { scheduledFnId });
					} else {
						// Email signup: wait for verification
						await ctx.db.insert('founderWelcomeEmails', {
							userId: user._id,
							signupEmail: user.email,
							status: 'pending_verification',
							createdAt: Date.now()
						});
					}
				}
			},

			/**
			 * Journey erasure covers customer-journey facts and admin customer email
			 * rows. It retries a failing first page later and never blocks the
			 * deletion. Founder email erasure also cancels pending sends and the
			 * component emails not yet handed to Resend. Organization cleanup runs
			 * in the deleting transaction, so its hooks still see the user.
			 */
			onDelete: async (ctx, user) => {
				if (isVisitor(user)) return;
				const passkeyDismissal = await ctx.db
					.query('passkeyNudgeDismissals')
					.withIndex('by_userId', (q) => q.eq('userId', user._id))
					.unique();
				if (passkeyDismissal) await ctx.db.delete('passkeyNudgeDismissals', passkeyDismissal._id);
				const tourRows = await ctx.db
					.query('productTours')
					.withIndex('by_userId_and_tourId', (q) => q.eq('userId', user._id))
					.take(TOUR_IDS.length);
				for (const row of tourRows) await ctx.db.delete('productTours', row._id);
				await incrementCounter(ctx, 'totalUsers', -1);
				if (user.role === 'admin') {
					await incrementCounter(ctx, 'adminCount', -1);
				}
				if (user.banned === true) {
					await incrementCounter(ctx, 'bannedCount', -1);
				}
				await startJourneyErasure(ctx, user._id);
				await startFounderEmailErasure(ctx, user._id);
				await eraseAccountActivity(ctx, user._id);
				await ctx.scheduler.runAfter(0, internal.oauth.cleanup.eraseUserGrants, {
					userId: user._id
				});
				await eraseOrganizationMemberships(ctx, user);
			},

			/**
			 * Notification scheduling stays unwrapped (see onCreate). The preference
			 * and support thread syncs are wrapped, so they cannot block a user update.
			 */
			onUpdate: async (ctx, newUser, oldUser) => {
				assertIdentityUnchangedWhileClosed(newUser, oldUser);
				if (isVisitor(newUser)) return;
				const becameVerified = oldUser.emailVerified !== true && newUser.emailVerified === true;
				const wasAdmin = oldUser.role === 'admin';
				const isAdmin = newUser.role === 'admin';
				const wasBanned = oldUser.banned === true;
				const isBanned = newUser.banned === true;
				const seededLocalAdmin = isLocalSeededAdmin(newUser);

				if (!wasAdmin && isAdmin) {
					await incrementCounter(ctx, 'adminCount', 1);
				} else if (wasAdmin && !isAdmin) {
					await incrementCounter(ctx, 'adminCount', -1);
				}
				if (!wasBanned && isBanned) {
					await incrementCounter(ctx, 'bannedCount', 1);
				} else if (wasBanned && !isBanned) {
					await incrementCounter(ctx, 'bannedCount', -1);
				}

				if (becameVerified && !seededLocalAdmin) {
					await scheduleNewUserSignupNotification(ctx, newUser);

					const founderRow = await ctx.db
						.query('founderWelcomeEmails')
						.withIndex('by_user', (q) => q.eq('userId', newUser._id))
						.unique();

					if (founderRow && founderRow.status === 'pending_verification') {
						if (newUser.email === founderRow.signupEmail) {
							// Sent 30 minutes after verification, whatever delay an older row stored
							const scheduledFnId = await ctx.scheduler.runAfter(
								FOUNDER_WELCOME_DELAY_MS,
								internal.emails.send.sendFounderWelcomeEmail,
								{ founderWelcomeId: founderRow._id }
							);
							await ctx.db.patch('founderWelcomeEmails', founderRow._id, {
								status: 'scheduled',
								scheduledFnId
							});
						} else {
							await ctx.db.patch('founderWelcomeEmails', founderRow._id, {
								status: 'skipped',
								skippedReason: 'email_changed'
							});
						}
					}

					// Founder feedback email: 48 hours from verification, if pending for
					// the address it was opened for. Only a pending row moves, so a
					// repeated update schedules nothing.
					const feedbackRow = await ctx.db
						.query('founderEmailSends')
						.withIndex('by_userId_and_email_and_dedupeKey', (q) =>
							q
								.eq('userId', newUser._id)
								.eq('email', 'feedback')
								.eq('dedupeKey', FOUNDER_FEEDBACK_DEDUPE_KEY)
						)
						.unique();
					if (feedbackRow?.status === 'pending_verification') {
						if (newUser.email === feedbackRow.recipientEmail) {
							const scheduledFnId = await ctx.scheduler.runAfter(
								getFounderFeedbackDelay(),
								internal.emails.founderEmails.sendFounderFeedbackEmail,
								{ sendId: feedbackRow._id }
							);
							await ctx.db.patch('founderEmailSends', feedbackRow._id, {
								status: 'scheduled',
								scheduledFnId
							});
						} else {
							await ctx.db.patch('founderEmailSends', feedbackRow._id, {
								status: 'skipped',
								skippedReason: 'email_changed'
							});
						}
					}
				}

				try {
					if (!wasAdmin && isAdmin) {
						await syncAdminPreferences(ctx, { userId: newUser._id, email: newUser.email });
					} else if (wasAdmin && !isAdmin) {
						// A demoted admin's preferences stay dormant
						await deactivateAdminPreferencesHelper(ctx, newUser._id);
					} else if (isAdmin && oldUser.email !== newUser.email) {
						await syncAdminPreferences(ctx, { userId: newUser._id, email: newUser.email });
					}
				} catch {
					console.error({ code: 'admin_preferences_sync_failed', userId: newUser._id });
				}

				if (oldUser.email !== newUser.email) {
					await ctx.scheduler.runAfter(0, internal.autumn.syncCustomerEmail, {
						userId: newUser._id,
						attempt: 0
					});
				}

				// Support threads denormalize userName/userEmail into searchText;
				// re-sync them so the admin support list reflects the new identity.
				if (oldUser.name !== newUser.name || oldUser.email !== newUser.email) {
					try {
						await ctx.runMutation(internal.support.threads.syncUserProfile, {
							userId: newUser._id,
							userName: newUser.name ?? undefined,
							userEmail: newUser.email
						});
					} catch {
						console.error({ code: 'support_profile_sync_failed', userId: newUser._id });
					}
				}
			}
		},
		// Write admission for a closed account. Each trigger runs inside the
		// component mutation that writes the row, so a refusal rolls the write
		// back, and its user read orders it against the closing write.
		oauthConsent: {
			onCreate: assertConsentIsCurrent,
			onUpdate: admitOwnedRow
		},
		oauthAccessToken: {
			onCreate: admitOwnedRow
		},
		oauthRefreshToken: {
			onCreate: assertRefreshHasGrant
		},
		account: {
			onCreate: admitOwnedRow,
			onUpdate: admitOwnedRow
		},
		passkey: {
			onCreate: admitOwnedRow
		},
		session: {
			/**
			 * Impersonation audit trail. The impersonate/stop-impersonating
			 * endpoints mint session cookies in the HTTP response and therefore
			 * cannot be wrapped in Convex mutations like the other admin actions,
			 * so their audit rows are written here, atomically with the session
			 * write itself. The admin plugin stamps `impersonatedBy` on every
			 * impersonation session, which also carries the acting admin.
			 */
			onCreate: async (ctx, session) => {
				await admitSession(ctx, session);
				await recordSessionActivity(ctx, session);
				if (session.impersonatedBy) {
					// The start row carries no duration on purpose: the impersonate
					// and stop_impersonation rows read as a pair, where the start
					// shows the time column and the stop shows the elapsed duration.
					await ctx.db.insert('adminAuditLogs', {
						adminUserId: session.impersonatedBy,
						action: 'impersonate',
						targetUserId: session.userId,
						metadata: {},
						timestamp: Date.now()
					});
				}
			},
			onUpdate: async (ctx, session, oldSession) => {
				if (session.updatedAt !== oldSession.updatedAt) await recordSessionActivity(ctx, session);
			},
			// Fires on explicit stop-impersonating and on cleanup of an expired
			// impersonation session; both mean the impersonation ended.
			onDelete: async (ctx, session) => {
				if (session.impersonatedBy) {
					// createdAt is typed as a number but can arrive as a Date from
					// the adapter; new Date(...) normalizes both. Math.max guards
					// against clock skew producing a negative duration.
					const startedAt = new Date(session.createdAt).getTime();
					await ctx.db.insert('adminAuditLogs', {
						adminUserId: session.impersonatedBy,
						action: 'stop_impersonation',
						targetUserId: session.userId,
						metadata: { durationMs: Math.max(0, Date.now() - startedAt) },
						timestamp: Date.now()
					});
				}
			}
		}
	}
});

/**
 * The component client with its caller resolvers replaced by `resolveCaller`,
 * which refuses a session that is not live (`account/lifecycle.ts`).
 */
export const authComponent = {
	...authClient,
	safeGetAuthUser: resolveCaller,
	getAuthUser: async (ctx: GenericCtx<DataModel>) => {
		const user = await resolveCaller(ctx);
		if (!user) throw new ConvexError('Unauthenticated');
		return user;
	}
};

// Triggers register only through these exports
export const { onCreate, onUpdate, onDelete } = authComponent.triggersApi();

export function buildTrustedOrigins(): string[] {
	const siteUrl = process.env.SITE_URL;
	if (!siteUrl) return [];
	try {
		return [new URL(siteUrl).origin];
	} catch {
		throw new Error(`Invalid SITE_URL: "${siteUrl}". Expected a valid URL.`);
	}
}

// The Convex plugin serves the public key set at this exact path. Only that
// response receives the short cache policy; every other auth endpoint keeps
// its own policy.
const JWKS_PATH = '/convex/jwks';
const JWKS_CACHE_CONTROL = 'public, max-age=60, must-revalidate';
const EMAIL_CAPABILITY_PREFLIGHT_PATHS = new Set([
	'/sign-up/email',
	'/request-password-reset',
	'/send-verification-email',
	'/change-email'
]);

const guardedDatabase = (ctx: GenericCtx<DataModel>) => {
	const createAdapter = authComponent.adapter(ctx);
	return (options: Parameters<typeof createAdapter>[0]) =>
		lifecycleGuardedAdapter(createAdapter(options), asOAuthError);
};

const MAX_CLIENT_NAME_LENGTH = 100;
const MAX_CLIENT_METADATA_LENGTH = 16_384;

const rejectOversizedRegistration = (body: unknown) => {
	const clientName =
		typeof body === 'object' && body !== null && 'client_name' in body
			? body.client_name
			: undefined;
	if (typeof clientName === 'string' && clientName.length > MAX_CLIENT_NAME_LENGTH) {
		throw new APIError('BAD_REQUEST', {
			error: 'invalid_client_metadata',
			error_description: `client_name exceeds ${MAX_CLIENT_NAME_LENGTH} characters`
		});
	}
	if ((JSON.stringify(body) ?? '').length > MAX_CLIENT_METADATA_LENGTH) {
		throw new APIError('BAD_REQUEST', {
			error: 'invalid_client_metadata',
			error_description: `client metadata exceeds ${MAX_CLIENT_METADATA_LENGTH} characters`
		});
	}
};

// Better Auth asks the current address for approval only when that address is
// verified. For any other account the link to the new address alone would do.
const assertMayChangeEmail = ({
	session,
	user
}: {
	session: object & { impersonatedBy?: unknown };
	user: { emailVerified: boolean };
}) => {
	if (user.emailVerified === true && !session.impersonatedBy) return;
	throw new APIError('FORBIDDEN', {
		code: 'EMAIL_CHANGE_NOT_ALLOWED',
		message: 'only the owner of a verified address can change it'
	});
};

const rejectVisitorSessionOverLimit = async (ctx: GenericCtx<DataModel>) => {
	const status = await supportRateLimiter.limit(requireRunMutationCtx(ctx), 'visitorSessionIssue');
	if (!status.ok) {
		throw new APIError('TOO_MANY_REQUESTS', { message: 'visitor session limit reached' });
	}
};

// Other paths can start an account session, whose cookie reads the same setting.
const VISITOR_RENEWAL_PATHS = new Set(['/get-session', '/convex/token']);

const VISITOR_LIFETIME = {
	context: { context: { sessionConfig: { expiresIn: VISITOR_SESSION_SECONDS } } }
};

const WITHOUT_REQUEST_DATA = { ipAddress: null, userAgent: null };

type SessionCookieContext = {
	getHeader: GenericEndpointContext['getHeader'];
	getSignedCookie: GenericEndpointContext['getSignedCookie'];
	context: Pick<AuthContext, 'authCookies' | 'secret'> & {
		internalAdapter: Pick<AuthContext['internalAdapter'], 'findSession'>;
	};
};

// A bearer token replaces the session cookie after this hook, so the cookie
// names the session of the request only without an Authorization header.
const sentByVisitor = async ({ getHeader, getSignedCookie, context }: SessionCookieContext) => {
	if (getHeader('authorization')) return false;
	const token = await getSignedCookie(context.authCookies.sessionToken.name, context.secret);
	return !!token && isVisitor((await context.internalAdapter.findSession(token))?.user);
};

type SignUpContext = Pick<AuthContext, 'createAuthCookie' | 'secret'>;

// The signature covers the account id only, so a neighbouring subdomain could
// set a copy from another browser. Browsers refuse that for the host prefix.
const signUpCookie = (context: SignUpContext, accountId: string) => {
	const { name, attributes } = context.createAuthCookie(`sign_up.${accountId}`, {
		maxAge: VISITOR_SESSION_SECONDS
	});
	return { name, attributes, prefix: attributes.secure ? ('host' as const) : undefined };
};

type SignUpAfterContext = {
	context: SignUpContext & { returned?: unknown };
	setSignedCookie: GenericEndpointContext['setSignedCookie'];
};

const rememberAccount = async (ctx: SignUpAfterContext, accountId: string) => {
	const { name, attributes, prefix } = signUpCookie(ctx.context, accountId);
	await ctx.setSignedCookie(name, accountId, ctx.context.secret, { ...attributes, prefix });
};

const rememberSignUp = async (ctx: SignUpAfterContext) => {
	const returned = ctx.context.returned;
	if (typeof returned !== 'object' || returned === null || !('user' in returned)) return;
	const user = returned.user;
	if (typeof user !== 'object' || user === null) return;
	if (!('id' in user) || typeof user.id !== 'string') return;
	await rememberAccount(ctx, user.id);
};

type VisitorLink = {
	anonymousUser: { user: { id: string } };
	newUser: { user: object & { id: string } };
	ctx: {
		path?: string;
		headers?: Headers;
		getSignedCookie: GenericEndpointContext['getSignedCookie'];
		context: SignUpContext;
	};
};

// The cookie at an OAuth callback can name another visitor than the one that
// started the sign-in. The server-side OAuth state names the one that started it.
async function visitorToLink(link: VisitorLink): Promise<string | null> {
	if (!link.ctx.path?.startsWith('/callback')) return link.anonymousUser.user.id;
	const started = (await getOAuthState())?.serverContext?.anonymousUserId;
	return typeof started === 'string' ? started : null;
}

const signedUpHere = async ({ ctx }: VisitorLink, accountId: string) => {
	const { name, prefix } = signUpCookie(ctx.context, accountId);
	const sent = ctx.headers?.get('cookie')?.split(/; ?/) ?? [];
	if (!sent.some((pair) => pair.startsWith(`${prefix ? '__Host-' : ''}${name}=`))) return false;
	return (await ctx.getSignedCookie(name, ctx.context.secret, prefix)) === accountId;
};

const linkVisitorSupport = async (ctx: GenericCtx<DataModel>, link: VisitorLink) => {
	const visitorId = await visitorToLink(link);
	const account = link.newUser.user;
	if (visitorId === null || isVisitor(account) || account.id === visitorId) return;
	if (link.ctx.path === '/verify-email' && !(await signedUpHere(link, account.id))) return;
	try {
		await requireRunMutationCtx(ctx).runMutation(internal.support.migration.linkVisitor, {
			visitorId,
			accountId: account.id
		});
	} catch {
		console.error({ code: 'support_visitor_link_failed', visitorId });
	}
};

const rejectRegistrationOverLimit = async (ctx: GenericCtx<DataModel>) => {
	const status = await appRateLimiter.limit(requireRunMutationCtx(ctx), 'oauthClientRegistration');
	if (!status.ok) {
		throw new APIError('TOO_MANY_REQUESTS', {
			error: 'too_many_requests',
			error_description: 'client registration limit reached'
		});
	}
};

type SignInAfterContext = SignUpAfterContext & {
	body: unknown;
	context: {
		internalAdapter: {
			findUserByEmail(email: string): Promise<{ user: { id: string } } | null>;
		};
	};
};

/**
 * Better Auth answers EMAIL_NOT_VERIFIED only after the password matched and
 * before it inserts a session, so the session trigger never sees a closed
 * account with an unverified address. This answer replaces it with the closure
 * code for that account; a wrong password never reaches it.
 */
const answerUnverifiedSignIn = async (ctx: SignInAfterContext) => {
	const returned = ctx.context.returned;
	if (!(returned instanceof APIError) || returned.body?.code !== 'EMAIL_NOT_VERIFIED') return;
	const email =
		typeof ctx.body === 'object' && ctx.body !== null && 'email' in ctx.body
			? ctx.body.email
			: undefined;
	if (typeof email !== 'string') return;
	const found = await ctx.context.internalAdapter.findUserByEmail(email.toLowerCase());
	if (!found) return;
	const closedAt = 'closedAt' in found.user ? found.user.closedAt : undefined;
	if (typeof closedAt === 'number') {
		throw new APIError('FORBIDDEN', { code: 'ACCOUNT_CLOSED', message: 'This account is closed' });
	}
	await rememberAccount(ctx, found.user.id);
};

function isTestEmailRequest(body: unknown): boolean {
	if (process.env.CAPABILITY_PROFILE !== 'test' || typeof body !== 'object' || body === null) {
		return false;
	}
	const email = 'email' in body ? body.email : undefined;
	return typeof email === 'string' && isTestEmail(email);
}

// Better Auth options for the adapter and the betterAuth CLI. `satisfies`
// instead of a return annotation keeps the concrete plugin types in createAuth.
// admin/mutations.impl.ts calls plugin endpoints such as auth.api.banUser in-process,
// which a plain BetterAuthOptions erases.
export const createAuthOptions = (ctx: GenericCtx<DataModel>) => {
	const oauthProviderPlugin = createOAuthProvider(ctx);
	return {
		baseURL: requireEnv('SITE_URL', { feature: 'Better Auth base URL' }),
		trustedOrigins: buildTrustedOrigins(),
		secret: requireEnv('BETTER_AUTH_SECRET', { feature: 'Better Auth session signing' }),
		// Admin actions must go through the custom mutations in
		// admin/mutations.impl.ts (atomic audit log + guards). Disabling the raw
		// HTTP endpoints closes the unguarded path; in-process auth.api calls
		// from those mutations are unaffected. See admin/adminHttpPaths.ts.
		disabledPaths: [
			...DISABLED_ADMIN_PATHS,
			...DISABLED_ORGANIZATION_PATHS,
			'/oauth2/delete-consent',
			'/oauth2/update-consent',
			'/oauth2/create-client',
			'/oauth2/update-client',
			'/oauth2/client/rotate-secret',
			'/oauth2/delete-client',
			'/oauth2/get-client',
			'/oauth2/get-clients'
		],
		database: guardedDatabase(ctx),
		advanced: {
			database: { defaultFindManyLimit: ORGANIZATION_CONFIG.membershipLimit }
		},
		user: {
			changeEmail: {
				enabled: true,
				sendChangeEmailConfirmation: async ({ user, newEmail, url }: SendEmailChangeArgs) => {
					await requireRunMutationCtx(ctx).runMutation(
						internal.emails.send.sendEmailChangeApproval,
						{
							email: requireAuthUserEmail(user, 'email change approval'),
							newEmail,
							approvalUrl: url,
							expiryMinutes: VERIFICATION_EXPIRY_MINUTES,
							userId: user.id
						}
					);
				}
			},
			additionalFields: {
				locale: {
					type: 'string',
					required: false,
					defaultValue: 'en',
					input: true,
					// Stored readers treat null as the default locale, so only
					// unsupported codes are rejected.
					validator: { input: val.nullable(val.picklist(LOCALE_CODES)) }
				},
				pendingVisitorId: {
					type: 'string',
					required: false,
					input: false,
					returned: false
				},
				closedAt: {
					type: 'number',
					required: false,
					input: false
				}
			}
		},
		databaseHooks: {
			user: {
				update: {
					// Someone else may have registered the new address since the link was
					// sent. The unique check would answer the click with a bare HTTP 500.
					before: async (user, endpoint) => {
						const callbackURL = endpoint?.query?.callbackURL;
						if (endpoint?.path !== '/verify-email' || !user.email || !callbackURL) return;
						if (!(await endpoint.context.internalAdapter.findUserByEmail(user.email))) return;
						const separator = callbackURL.includes('?') ? '&' : '?';
						throw endpoint.redirect(`${callbackURL}${separator}error=USER_ALREADY_EXISTS`);
					}
				}
			},
			session: {
				create: {
					before: async (session, endpoint) => {
						if (endpoint?.path === '/sign-in/anonymous') {
							const expiresAt = new Date(Date.now() + VISITOR_SESSION_SECONDS * 1000);
							return { data: { ...session, ...WITHOUT_REQUEST_DATA, expiresAt } };
						}
						const start = await startMembership(ctx, session.userId, organizationStartPreference);
						if (start) return { data: { ...session, activeOrganizationId: start.organizationId } };
					}
				},
				update: {
					before: async (session, endpoint) => {
						if (!isVisitor(endpoint?.context.session?.user)) return;
						return { data: { ...session, ...WITHOUT_REQUEST_DATA } };
					}
				}
			}
		},
		account: {
			encryptOAuthTokens: true
		},
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 10,
			// Raise Better Auth's default 128 cap to allow long passphrases
			maxPasswordLength: 256,
			// Invalidate all other sessions after a password reset (e.g. account recovery after takeover)
			revokeSessionsOnPasswordReset: true,
			requireEmailVerification: true,
			password: { hash: hashPassword, verify: verifyPassword },
			sendResetPassword: async ({ user, url }: SendResetPasswordArgs) => {
				if (isVisitor(user)) return;
				const mutationCtx = requireRunMutationCtx(ctx);
				const email = requireAuthUserEmail(user, 'reset password email');
				// Better Auth sends this for an OAuth-only account too, and the link
				// works there: resetPassword creates the credential account it lacks.
				// Only the wording has to know the difference.
				try {
					await mutationCtx.scheduler.runAfter(0, internal.emails.send.sendResetPasswordEmail, {
						email,
						resetUrl: url,
						userName: user.name ?? undefined,
						userId: user.id
					});
				} catch {
					console.error({ code: 'password_reset_mail_schedule_failed' });
				}
			}
		},
		emailVerification: {
			sendVerificationEmail: async ({ user, url }: SendVerificationEmailArgs) => {
				if (isVisitor(user)) return;
				const mutationCtx = requireRunMutationCtx(ctx);
				const email = requireAuthUserEmail(user, 'verification email');
				await mutationCtx.runMutation(internal.emails.send.sendVerificationEmail, {
					email,
					verificationUrl: url,
					expiryMinutes: VERIFICATION_EXPIRY_MINUTES,
					userId: user.id
				});
			},
			expiresIn: VERIFICATION_EXPIRY_MINUTES * 60,
			sendOnSignUp: true,
			// Password sign-in on an unverified account is the documented way out
			// of a rejected OAuth link. Without this the attempt is rejected with
			// no new link, and the old one has usually expired by then. The
			// sign-in page's EMAIL_NOT_VERIFIED message also relies on it: Better
			// Auth raises that code only after the password matches, and the
			// message tells the user the new link is already on its way.
			sendOnSignIn: true,
			autoSignInAfterVerification: true
		},
		socialProviders: {
			google:
				googleOAuth.clientId && googleOAuth.clientSecret
					? {
							enabled: googleOAuth.enabled,
							clientId: googleOAuth.clientId,
							clientSecret: googleOAuth.clientSecret
						}
					: undefined,
			github:
				githubOAuth.clientId && githubOAuth.clientSecret
					? {
							enabled: githubOAuth.enabled,
							clientId: githubOAuth.clientId,
							clientSecret: githubOAuth.clientSecret
						}
					: undefined
		},
		hooks: {
			// Better Auth runs some email callbacks in the background after committing
			// user or verification state. Reject email-producing routes before their
			// handlers can write when the complete delivery group is unavailable.
			before: createAuthMiddleware(async (hookCtx) => {
				if (hookCtx.path === '/oauth2/register') {
					rejectOversizedRegistration(hookCtx.body);
					return rejectRegistrationOverLimit(ctx);
				}
				if (hookCtx.path === '/admin/impersonate-user') {
					const body: unknown = hookCtx.body;
					if (typeof body !== 'object' || body === null || !('userId' in body)) return;
					// The endpoint's body schema coerces userId with z.coerce.string().
					const userId = String(body.userId);
					if (isVisitor(await hookCtx.context.internalAdapter.findUserById(userId))) {
						throw new APIError('FORBIDDEN', { message: 'visitors cannot be impersonated' });
					}
					return;
				}
				if (hookCtx.path === '/sign-in/anonymous') {
					const current = await getSessionFromCtx(hookCtx, { disableRefresh: true });
					if (current && !isVisitor(current.user)) {
						throw new APIError('BAD_REQUEST', { message: 'already signed in' });
					}
					await rejectVisitorSessionOverLimit(ctx);
					return VISITOR_LIFETIME;
				}
				if (VISITOR_RENEWAL_PATHS.has(hookCtx.path)) {
					return (await sentByVisitor(hookCtx)) ? VISITOR_LIFETIME : undefined;
				}
				if (!EMAIL_CAPABILITY_PREFLIGHT_PATHS.has(hookCtx.path) || isTestEmailRequest(hookCtx.body))
					return;
				requireEmailConfiguration();
			}),
			after: createAuthMiddleware(async (ctx) => {
				// The passkey plugin returns the raw user row, past `returned: false`.
				if (ctx.path.startsWith('/passkey/verify-')) {
					const returned: unknown = ctx.context.returned;
					if (typeof returned !== 'object' || returned === null || !('user' in returned)) return;
					const user: unknown = returned.user;
					if (typeof user !== 'object' || user === null || !('pendingVisitorId' in user)) return;
					const { pendingVisitorId: _hidden, ...visible } = user;
					return ctx.json({ ...returned, user: visible });
				}
				if (ctx.path === '/sign-up/email') return await rememberSignUp(ctx);
				if (ctx.path === '/sign-in/email') return await answerUnverifiedSignIn(ctx);
				// The key set is identical for every caller, so consumers may use their own
				// HTTP cache instead of reloading before every verification. The 60-second
				// value bounds normal copy freshness and is not a revocation deadline. A newly
				// rotated `kid` remains rejected until the next successful refetch, while a
				// consumer receiving persistent 5xx responses could already retain its old copy
				// indefinitely. Only a successful response carries the `keys` array; the
				// dispatcher's error shape does not.
				if (ctx.path !== JWKS_PATH || ctx.method !== 'GET') return;
				const returned = ctx.context.returned;
				if (typeof returned !== 'object' || returned === null) return;
				if (!Array.isArray((returned as { keys?: unknown }).keys)) return;
				ctx.setHeader('Cache-Control', JWKS_CACHE_CONTROL);
			})
		},
		plugins: [
			convex({
				authConfig,
				jwksRotateOnTokenGenerationError: true
			}),
			passkey(),
			anonymous({
				disableDeleteAnonymousUser: true,
				onLinkAccount: (link) => linkVisitorSupport(ctx, link)
			}),
			admin({
				defaultRole: 'user',
				adminRoles: ['admin']
			}),
			oauthProviderPlugin,
			mcpAccess(oauthProviderPlugin),
			organization(organizationOptions(ctx))
		]
	} satisfies BetterAuthOptions;
};

type PasswordResetRequest = { email: string; redirectTo?: string };

const PASSWORD_RESET_ACCEPTED = {
	status: true,
	message: 'If this email exists in our system, check your email for the reset link'
};

const passwordResetAdmission = (ctx: GenericCtx<DataModel>) =>
	({
		id: 'password-reset-admission',
		endpoints: {
			requestPasswordReset: createAuthEndpoint(
				requestPasswordReset.path,
				requestPasswordReset.options,
				async (endpointCtx) => {
					if (!endpointCtx.context.options.emailAndPassword?.sendResetPassword) {
						throw APIError.from('BAD_REQUEST', {
							message: "Reset password isn't enabled",
							code: 'RESET_PASSWORD_DISABLED'
						});
					}
					const { email, redirectTo } = endpointCtx.body;
					try {
						await requireRunMutationCtx(ctx).scheduler.runAfter(
							0,
							internal.auth.issuePasswordReset,
							{ email, redirectTo }
						);
					} catch {
						throw APIError.from('SERVICE_UNAVAILABLE', {
							message: 'Password reset is unavailable, try again later',
							code: 'PASSWORD_RESET_UNAVAILABLE'
						});
					}
					return endpointCtx.json(PASSWORD_RESET_ACCEPTED);
				}
			)
		}
	}) satisfies BetterAuthPlugin;

const emailChangeAdmission = () =>
	({
		id: 'email-change-admission',
		endpoints: {
			changeEmail: createAuthEndpoint(
				changeEmail.path,
				changeEmail.options,
				async (endpointCtx) => {
					// The global before hook runs ahead of the bearer hook and sees no session
					// that arrives as a token, so the check reads the one the endpoint uses.
					assertMayChangeEmail(endpointCtx.context.session);
					return await changeEmail(endpointCtx);
				}
			)
		}
	}) satisfies BetterAuthPlugin;

export const createAuth = (ctx: GenericCtx<DataModel>) => {
	const options = createAuthOptions(ctx);
	return betterAuth({
		...options,
		plugins: [
			...options.plugins,
			passwordResetAdmission(ctx),
			passwordCommit(ctx),
			emailChangeAdmission()
		]
	});
};

export const authContext = (ctx: GenericMutationCtx<DataModel>) =>
	betterAuth(createAuthOptions(ctx)).$context;

const issuanceLogger: BetterAuthOptions['logger'] = {
	log: (level) => {
		const event = { code: 'password_reset_auth_log', level };
		if (level === 'error') console.error(event);
		else console.warn(event);
	}
};

export const issuePasswordReset = async (
	ctx: GenericActionCtx<DataModel>,
	request: PasswordResetRequest
): Promise<void> => {
	try {
		const holder = await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: 'email', operator: 'eq', value: request.email.toLowerCase() }],
			select: ['closedAt']
		});
		if (holder !== null && isClosed(holder)) return;
		await betterAuth({
			...createAuthOptions(ctx),
			logger: issuanceLogger
		}).api.requestPasswordReset({ body: request });
	} catch {
		console.error({ code: 'password_reset_issuance_failed' });
	}
};
