// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import { SITE_URL, closeAccount, stubAuthEnv } from '../account/lifecycle.fixtures';
import { resend } from '../emails/resend';
import {
	addMember,
	createOrganization,
	harness,
	memberRows,
	refusal,
	refusals,
	sessionRows,
	signedIn,
	type Harness,
	type SignedIn
} from './organizations.fixtures';

vi.hoisted(() => vi.stubEnv('RESEND_API_KEY', 're_test'));

const config = vi.hoisted(() => ({
	collaboration: true,
	organizationLimit: 10,
	membershipLimit: 100
}));

vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: config
}));

type SentEmail = { to: string; subject: string; html: string; text: string };
const sent: SentEmail[] = [];

beforeEach(() => {
	stubAuthEnv();
	vi.stubEnv('RESEND_API_KEY', 're_test');
	vi.stubEnv('AUTH_EMAIL', 'team@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(resend, 'sendEmail').mockImplementation(async (_ctx, options: unknown) => {
		const { to, subject, html, text } = options as SentEmail;
		sent.push({ to, subject, html, text });
		return 'email-id' as never;
	});
});

afterEach(() => {
	sent.length = 0;
	config.collaboration = true;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const mutations = api.organizations.mutations;
const queries = api.organizations.queries;
const refused = (code: string) => ({ code });
const HOUR = 60 * 60 * 1000;

const invitationRows = async (t: Harness, organizationId: string) =>
	(
		await t.query(components.betterAuth.adapter.findMany, {
			model: 'invitation',
			where: [{ field: 'organizationId', operator: 'eq', value: organizationId }],
			paginationOpts: { cursor: null, numItems: 100 }
		})
	).page as Array<{ _id: string; email: string; role: string; status: string; expiresAt: number }>;

const setExpiry = (t: Harness, invitationId: string, expiresAt: number) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'invitation',
			where: [{ field: '_id', operator: 'eq', value: invitationId }],
			update: { expiresAt }
		}
	});

const invite = (
	inviter: SignedIn,
	organizationId: string,
	email: string,
	role: 'owner' | 'admin' | 'member' = 'member',
	resend?: boolean
) =>
	inviter.caller.mutation(mutations.invite, {
		organizationId,
		email,
		role,
		...(resend === undefined ? {} : { resend })
	});

async function organizationOf(t: Harness) {
	const owner = await signedIn(t);
	return { owner, organizationId: await createOrganization(owner) };
}

describe('organization invitations', () => {
	it('lets an owner invite and mails the accept link, and refuses a plain member', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const member = await signedIn(t);
		await addMember(t, organizationId, member.id, 'member');

		expect(await refusal(invite(member, organizationId, 'guest@closure.test'))).toEqual(
			refused('YOU_ARE_NOT_ALLOWED_TO_INVITE_USERS_TO_THIS_ORGANIZATION')
		);
		expect(await invitationRows(t, organizationId)).toEqual([]);
		expect(sent).toEqual([]);

		const { invitationId } = await invite(owner, organizationId, 'Guest@Closure.test');

		expect(
			(await invitationRows(t, organizationId)).map(({ _id, email, status }) => ({
				_id,
				email,
				status
			}))
		).toEqual([{ _id: invitationId, email: 'guest@closure.test', status: 'pending' }]);
		const link = `${SITE_URL}/en/accept-invitation/${invitationId}`;
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ to: 'guest@closure.test', subject: 'Ada invited you to Acme' });
		expect(sent[0]?.html).toContain(`href="${link}"`);
		expect(sent[0]?.text).toContain(link);
	});

	it('refuses an invitation accepted or read by another address', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const recipient = await signedIn(t);
		const stranger = await signedIn(t);
		const { invitationId } = await invite(owner, organizationId, recipient.email);

		expect(
			await refusals([
				() => stranger.caller.mutation(mutations.acceptInvitation, { invitationId }),
				() => stranger.caller.mutation(mutations.rejectInvitation, { invitationId }),
				() => stranger.caller.query(queries.invitation, { invitationId })
			])
		).toEqual(Array(3).fill(refused('YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION')));
		expect((await invitationRows(t, organizationId)).map((row) => row.status)).toEqual(['pending']);
		expect(await memberRows(t, organizationId)).toHaveLength(1);
	});

	it('refuses an expired invitation', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const recipient = await signedIn(t);
		const { invitationId } = await invite(owner, organizationId, recipient.email);
		await setExpiry(t, invitationId, Date.now() - 1);

		expect(
			await refusal(recipient.caller.mutation(mutations.acceptInvitation, { invitationId }))
		).toEqual(refused('INVITATION_NOT_FOUND'));
		expect(await memberRows(t, organizationId)).toHaveLength(1);
	});

	it('shows the invitation to its recipient and makes the organization active on accept', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const recipient = await signedIn(t);
		const { invitationId } = await invite(owner, organizationId, recipient.email, 'admin');

		expect(await recipient.caller.query(queries.invitation, { invitationId })).toMatchObject({
			id: invitationId,
			organization: { id: organizationId, name: 'Acme' },
			inviterName: 'Ada',
			role: 'admin',
			status: 'pending'
		});
		expect(await recipient.caller.mutation(mutations.acceptInvitation, { invitationId })).toEqual({
			organizationId
		});

		expect((await memberRows(t, organizationId)).map((row) => [row.userId, row.role])).toEqual([
			[owner.id, 'owner'],
			[recipient.id, 'admin']
		]);
		expect((await sessionRows(t, recipient.id))[0]?.activeOrganizationId).toBe(organizationId);
		expect((await invitationRows(t, organizationId)).map((row) => row.status)).toEqual([
			'accepted'
		]);
	});

	it('rolls back a new invitation and keeps a resent one when the enqueue fails', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const { invitationId } = await invite(owner, organizationId, 'first@closure.test');
		const storedExpiry = Date.now() + HOUR;
		await setExpiry(t, invitationId, storedExpiry);
		vi.mocked(resend.sendEmail).mockImplementation(async () => {
			await Promise.resolve();
			throw new Error('email queue unavailable');
		});

		expect(await refusal(invite(owner, organizationId, 'second@closure.test'))).toMatch(
			'email queue unavailable'
		);
		expect(
			await refusal(invite(owner, organizationId, 'first@closure.test', 'member', true))
		).toMatch('email queue unavailable');

		expect(
			(await invitationRows(t, organizationId)).map(({ _id, expiresAt }) => ({ _id, expiresAt }))
		).toEqual([{ _id: invitationId, expiresAt: storedExpiry }]);
	});

	it('resends a pending invitation with a fresh expiry', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const { invitationId } = await invite(owner, organizationId, 'first@closure.test');
		await setExpiry(t, invitationId, Date.now() + HOUR);

		expect(await refusal(invite(owner, organizationId, 'first@closure.test'))).toEqual(
			refused('USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION')
		);
		expect(await invite(owner, organizationId, 'first@closure.test', 'member', true)).toEqual({
			invitationId
		});

		const [row] = await invitationRows(t, organizationId);
		expect(row?.expiresAt).toBeGreaterThan(Date.now() + 47 * HOUR);
		expect(sent.map((email) => email.to)).toEqual(['first@closure.test', 'first@closure.test']);
	});

	it('replaces an expired invitation with one live row when invited again', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const { invitationId: expired } = await invite(owner, organizationId, 'again@closure.test');
		await setExpiry(t, expired, Date.now() - 1);

		const { invitationId } = await invite(
			owner,
			organizationId,
			'again@closure.test',
			'member',
			true
		);
		expect(invitationId).not.toBe(expired);
		await owner.caller.mutation(mutations.cancelInvitation, { invitationId: expired });

		const rows = await invitationRows(t, organizationId);
		expect(rows.map(({ _id, status }) => [_id, status])).toEqual([
			[expired, 'canceled'],
			[invitationId, 'pending']
		]);
		expect(
			(await owner.caller.query(queries.detail, { organizationId })).invitations.map(
				({ id, email }) => [id, email]
			)
		).toEqual([[invitationId, 'again@closure.test']]);
		expect(rows.find(({ _id }) => _id === invitationId)?.expiresAt).toBeGreaterThan(Date.now());
	});

	it('allows one address a burst of five invitation emails across organizations', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const other = await organizationOf(t);
		await invite(owner, organizationId, 'first@closure.test');
		for (let i = 0; i < 3; i++) {
			await invite(owner, organizationId, 'first@closure.test', 'member', true);
		}
		await invite(other.owner, other.organizationId, 'First@closure.test');

		expect(
			await refusal(invite(owner, organizationId, 'first@closure.test', 'member', true))
		).toMatchObject(refused('RATE_LIMITED'));
		expect(await refusal(invite(other.owner, other.organizationId, 'second@closure.test'))).toEqual(
			{
				resolved: { invitationId: expect.any(String) }
			}
		);
		expect(sent.filter((email) => email.to.toLowerCase() === 'first@closure.test')).toHaveLength(5);
	});

	it('allows one inviter twenty invitation emails across addresses', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const other = await organizationOf(t);
		for (let i = 0; i < 20; i++) await invite(owner, organizationId, `invitee-${i}@closure.test`);

		expect(await refusal(invite(owner, organizationId, 'invitee-20@closure.test'))).toMatchObject(
			refused('RATE_LIMITED')
		);
		expect(
			await refusal(invite(other.owner, other.organizationId, 'invitee-20@closure.test'))
		).toEqual({ resolved: { invitationId: expect.any(String) } });
		expect(sent).toHaveLength(21);
	}, 60_000);

	it('keeps an open owner when an invitation is accepted after the sole owner closed', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const memberInvitee = await signedIn(t);
		const ownerInvitee = await signedIn(t);
		const memberInvitation = await invite(owner, organizationId, memberInvitee.email);
		const ownerInvitation = await invite(owner, organizationId, ownerInvitee.email, 'owner');
		await closeAccount(t, owner.id);

		expect(
			await refusal(memberInvitee.caller.mutation(mutations.acceptInvitation, memberInvitation))
		).toEqual(refused('OPEN_OWNER_REQUIRED'));
		expect((await memberRows(t, organizationId)).map((row) => row.userId)).toEqual([owner.id]);

		await ownerInvitee.caller.mutation(mutations.acceptInvitation, ownerInvitation);

		expect((await memberRows(t, organizationId)).map((row) => [row.userId, row.role])).toEqual([
			[owner.id, 'owner'],
			[ownerInvitee.id, 'owner']
		]);
		expect(
			(await invitationRows(t, organizationId)).map(({ email, status }) => [email, status])
		).toEqual([
			[memberInvitee.email, 'pending'],
			[ownerInvitee.email, 'accepted']
		]);
	});

	it('lets the recipient reject and a manager cancel, and refuses other members', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const member = await signedIn(t);
		await addMember(t, organizationId, member.id, 'member');
		const stranger = await signedIn(t);
		const recipient = await signedIn(t);
		const rejected = await invite(owner, organizationId, recipient.email);
		const canceled = await invite(owner, organizationId, 'other@closure.test');

		expect(
			await refusals([
				() => stranger.caller.mutation(mutations.cancelInvitation, canceled),
				() => member.caller.mutation(mutations.cancelInvitation, canceled)
			])
		).toEqual([
			refused('USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION'),
			refused('YOU_ARE_NOT_ALLOWED_TO_CANCEL_THIS_INVITATION')
		]);

		await recipient.caller.mutation(mutations.rejectInvitation, rejected);
		await owner.caller.mutation(mutations.cancelInvitation, canceled);

		expect(
			(await invitationRows(t, organizationId)).map(({ email, status }) => [email, status])
		).toEqual([
			[recipient.email, 'rejected'],
			['other@closure.test', 'canceled']
		]);
	});

	it('refuses every invitation function for an impersonated session and while collaboration is off', async () => {
		const t = harness();
		const { owner, organizationId } = await organizationOf(t);
		const recipient = await signedIn(t);
		const impersonated = await signedIn(t, { impersonatedBy: owner.id });
		const args = await invite(owner, organizationId, recipient.email);
		const calls = (caller: SignedIn['caller']) => [
			() =>
				caller.mutation(mutations.invite, {
					organizationId,
					email: 'x@closure.test',
					role: 'member'
				}),
			() => caller.mutation(mutations.cancelInvitation, args),
			() => caller.mutation(mutations.acceptInvitation, args),
			() => caller.mutation(mutations.rejectInvitation, args)
		];

		expect(await refusals(calls(impersonated.caller))).toEqual(
			Array(4).fill(refused('IMPERSONATION_NOT_ALLOWED'))
		);

		config.collaboration = false;
		expect(
			await refusals([
				...calls(owner.caller),
				() => recipient.caller.query(queries.invitation, args)
			])
		).toEqual(Array(5).fill(refused('ORGANIZATIONS_DISABLED')));
		expect((await invitationRows(t, organizationId)).map((row) => row.status)).toEqual(['pending']);
	});
});
