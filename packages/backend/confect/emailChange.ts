import type { GenericCtx } from '@convex-dev/better-auth';
import { requireRunMutationCtx } from '@convex-dev/better-auth/utils';
import type { AuthContext, BetterAuthPlugin } from 'better-auth';
import { APIError, changeEmail, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { constantTimeEqual, generateRandomString } from 'better-auth/crypto';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components, internal } from '../convex/_generated/api';
import type { DataModel } from '../convex/_generated/dataModel';
import type { MutationCtx } from '../convex/_generated/server';
import { isClosed } from './account/lifecycle';
import { requireEnv } from './env';
import { extractLocaleFromUrl } from './i18n/translations';
import { EmailChangeStep, type EmailChangeRejection } from './schemas/emailChange';
import { isVisitor } from './utils/visitor';

/**
 * Changing the address of an account takes two links: the current address
 * approves, then the new one confirms. Both open a page whose button posts the
 * token back, so opening a link changes nothing.
 *
 * Better Auth's own links are signed tokens that stay valid until they expire.
 * Here the open step is one stored row per account: each link works once, a
 * newer request replaces an older one, and `endEmailChange` withdraws it.
 */

type InternalAdapter = AuthContext['internalAdapter'];

type ChangeRequest = { sessionToken: string; newEmail: string; locale: string };
type RequestRejection = 'EMAIL_CHANGE_NOT_ALLOWED';
type LinkUse = { token: string; callerId: string | null };
type LinkOutcome = { rejection: EmailChangeRejection } | { step: EmailChangeStep };

const LINK_MINUTES = 60;
const RESET_LINK_PAGE = 100;

const OpenStep = Schema.fromJsonString(
	Schema.Struct({
		secret: Schema.String,
		step: EmailChangeStep,
		newEmail: Schema.String,
		locale: Schema.String
	})
);
const encodeOpenStep = Schema.encodeSync(OpenStep);
const decodeOpenStep = Schema.decodeUnknownOption(OpenStep);

const LinkPress = Schema.toStandardSchemaV1(Schema.Struct({ token: Schema.String }));

const identifierOf = (userId: string) => `email-change:${userId}`;

/** Withdraws the open link of an account, whichever step it belongs to. */
export async function endEmailChange(
	ctx: Pick<MutationCtx, 'runMutation'>,
	userId: string
): Promise<void> {
	await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
		input: {
			model: 'verification',
			where: [{ field: 'identifier', operator: 'eq', value: identifierOf(userId) }]
		},
		paginationOpts: { cursor: null, numItems: 10 }
	});
}

/** Deletes the password reset links that were mailed to the previous address. */
export async function endPasswordResets(
	ctx: Pick<MutationCtx, 'runMutation'>,
	userId: string
): Promise<void> {
	let cursor: string | null = null;
	do {
		const page: { isDone: boolean; continueCursor: string } = await ctx.runMutation(
			components.betterAuth.adapter.deleteMany,
			{
				input: {
					model: 'verification',
					where: [
						{ field: 'value', operator: 'eq', value: userId },
						{ field: 'identifier', operator: 'starts_with', value: 'reset-password:' }
					]
				},
				paginationOpts: { cursor, numItems: RESET_LINK_PAGE }
			}
		);
		cursor = page.isDone ? null : page.continueCursor;
	} while (cursor !== null);
}

async function openStep(
	ctx: MutationCtx,
	internalAdapter: InternalAdapter,
	{
		userId,
		email,
		...change
	}: {
		userId: string;
		email: string;
		step: EmailChangeStep;
		newEmail: string;
		locale: string;
	}
): Promise<void> {
	await endEmailChange(ctx, userId);
	const secret = generateRandomString(32);
	await internalAdapter.createVerificationValue({
		identifier: identifierOf(userId),
		value: encodeOpenStep({ ...change, secret }),
		expiresAt: new Date(Date.now() + LINK_MINUTES * 60 * 1000)
	});

	const url = new URL(`/${change.locale}/email-change`, requireEnv('SITE_URL'));
	url.searchParams.set('step', change.step);
	url.searchParams.set('token', `${userId}.${secret}`);
	await ctx.runMutation(internal.emails.send.sendEmailChange, {
		...change,
		email,
		url: url.href,
		expiryMinutes: LINK_MINUTES
	});
}

/**
 * Starts a change and mails the approval link to the current address. Whether
 * another account holds the new address shows only at the last step, to the
 * reader of that mailbox.
 */
export async function requestEmailChange(
	ctx: MutationCtx,
	internalAdapter: InternalAdapter,
	args: ChangeRequest
): Promise<RequestRejection | null> {
	const current = await internalAdapter.findSession(args.sessionToken);
	if (
		!current ||
		new Date(current.session.expiresAt).getTime() <= Date.now() ||
		current.session.impersonatedBy ||
		current.user.emailVerified !== true ||
		isVisitor(current.user)
	) {
		return 'EMAIL_CHANGE_NOT_ALLOWED';
	}
	await openStep(ctx, internalAdapter, {
		userId: current.user.id,
		email: current.user.email,
		step: 'approval',
		newEmail: args.newEmail,
		locale: args.locale
	});
	return null;
}

/**
 * Carries out the step a link stands for, in one transaction: a mail that
 * cannot be sent leaves the link usable.
 */
export async function commitEmailChange(
	ctx: MutationCtx,
	internalAdapter: InternalAdapter,
	{ token, callerId }: LinkUse
): Promise<LinkOutcome> {
	const [userId = '', secret = ''] = token.split('.');
	const row = await internalAdapter.findVerificationValue(identifierOf(userId));
	const open = Option.getOrNull(decodeOpenStep(row?.value));
	if (!row || !open || !constantTimeEqual(open.secret, secret) || row.expiresAt < new Date()) {
		return { rejection: 'INVALID_TOKEN' };
	}
	const holder = await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [{ field: '_id', operator: 'eq', value: userId }],
		select: ['closedAt']
	});
	if (!holder || isClosed(holder)) return { rejection: 'INVALID_TOKEN' };
	if (callerId !== null && callerId !== userId) return { rejection: 'OTHER_ACCOUNT' };

	if (open.step === 'approval') {
		await openStep(ctx, internalAdapter, {
			userId,
			email: open.newEmail,
			step: 'confirmation',
			newEmail: open.newEmail,
			locale: open.locale
		});
		return { step: open.step };
	}

	await endEmailChange(ctx, userId);
	if (await internalAdapter.findUserByEmail(open.newEmail)) {
		return { rejection: 'USER_ALREADY_EXISTS' };
	}
	await internalAdapter.updateUser(userId, { email: open.newEmail });
	return { step: open.step };
}

const runRequest = (
	ctx: GenericCtx<DataModel>,
	args: ChangeRequest
): Promise<RequestRejection | null> =>
	requireRunMutationCtx(ctx).runMutation(internal.auth.requestEmailChange, args);

const runCommit = (ctx: GenericCtx<DataModel>, args: LinkUse): Promise<LinkOutcome> =>
	requireRunMutationCtx(ctx).runMutation(internal.auth.commitEmailChange, args);

export const emailChange = (ctx: GenericCtx<DataModel>) =>
	({
		id: 'email-change',
		endpoints: {
			changeEmail: createAuthEndpoint(
				changeEmail.path,
				changeEmail.options,
				async (endpointCtx) => {
					const { session, user } = endpointCtx.context.session;
					const newEmail = endpointCtx.body.newEmail.toLowerCase();
					if (newEmail === user.email) {
						throw APIError.fromStatus('BAD_REQUEST', { message: 'Email is the same' });
					}
					const rejection = await runRequest(ctx, {
						sessionToken: session.token,
						newEmail,
						locale: extractLocaleFromUrl(endpointCtx.body.callbackURL)
					});
					if (rejection) {
						throw new APIError('FORBIDDEN', {
							code: rejection,
							message: 'only the owner of a verified address can change it'
						});
					}
					return endpointCtx.json({ status: true });
				}
			),
			commitEmailChange: createAuthEndpoint(
				'/change-email/commit',
				{ method: 'POST', body: LinkPress },
				async (endpointCtx) => {
					const caller = (await getSessionFromCtx(endpointCtx))?.user;
					const outcome = await runCommit(ctx, {
						token: endpointCtx.body.token,
						callerId: caller && !isVisitor(caller) ? caller.id : null
					});
					if ('rejection' in outcome) {
						throw new APIError('BAD_REQUEST', {
							code: outcome.rejection,
							message: 'the change was not carried out'
						});
					}
					return endpointCtx.json({ status: true, step: outcome.step });
				}
			)
		}
	}) satisfies BetterAuthPlugin;
