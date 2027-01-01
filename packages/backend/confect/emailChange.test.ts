// @vitest-environment node
import type { SendEmailOptions } from '@convex-dev/resend';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import de from '@repo/product-config/src/i18n/de.json';
import {
	PASSWORD,
	SITE_URL,
	closeAccount,
	createSession,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	type Harness
} from './account/lifecycle.fixtures';
import { api, components, internal } from '../convex/_generated/api';
import { resend } from './emails/resend';

const NEW_EMAIL = 'ada.new@change.test';
const PAGE = '/de/email-change';
const NEW_PASSWORD = 'Another-Horse-9';
const RESET_TOKEN = 'reset-token';

let sent: SendEmailOptions[] = [];
let billing: Array<{ url: string; body: unknown }> = [];
let billingAnswers: Array<() => Response> = [];

beforeEach(() => {
	stubAuthEnv();
	vi.useFakeTimers();
	vi.stubEnv('RESEND_API_KEY', 'configured-resend-key');
	vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_mock');
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	sent = [];
	billing = [];
	billingAnswers = [];
	vi.spyOn(resend, 'sendEmail').mockImplementation((async (
		_ctx: unknown,
		options: SendEmailOptions
	) => {
		sent.push(options);
		return 'email-id';
	}) as never);
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		billing.push({ url, body: JSON.parse(String(init.body)) });
		return billingAnswers.shift()?.() ?? Response.json({ id: 'customer' });
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const post = (body: unknown, headers: Record<string, string> = {}) => ({
	method: 'POST',
	headers: { 'content-type': 'application/json', origin: SITE_URL, ...headers },
	body: JSON.stringify(body)
});

const cookiesOf = (response: Response) => {
	const latest = new Map(
		response.headers.getSetCookie().map((header) => {
			const pair = header.split(';')[0] ?? '';
			return [pair.slice(0, pair.indexOf('=')), pair] as const;
		})
	);
	return [...latest.values()].join('; ');
};

const signIn = async (t: Harness, email: string) =>
	cookiesOf(await t.fetch('/api/auth/sign-in/email', post({ email, password: PASSWORD })));

const requestChange = (t: Harness, headers: Record<string, string>, newEmail = NEW_EMAIL) =>
	t.fetch('/api/auth/change-email', post({ newEmail, callbackURL: PAGE }, headers));

const linkOf = (mail: SendEmailOptions | undefined) => {
	const link = mail?.text?.match(/https:\/\/\S+\/email-change\?[^\s\]]+/)?.[0];
	if (!link) throw new Error('the mail carries no link');
	return new URL(link);
};

const press = async (
	t: Harness,
	mail: SendEmailOptions | undefined,
	headers: Record<string, string> = {}
) => {
	const token = linkOf(mail).searchParams.get('token');
	const response = await t.fetch('/api/auth/change-email/commit', post({ token }, headers));
	const body: { step?: string; code?: string } | null = await response.json().catch(() => null);
	return { status: response.status, result: body?.step ?? body?.code };
};

const APPROVED = { status: 200, result: 'approval' };
const CHANGED = { status: 200, result: 'confirmation' };
const refused = (result: string) => ({ status: 400, result });

const userOf = async (t: Harness, id: string) => (await rawRows(t, 'user', '_id', id))[0];

const openReset = (t: Harness, userId: string, token = RESET_TOKEN) =>
	rawInsert(t, 'verification', {
		identifier: `reset-password:${token}`,
		value: userId,
		expiresAt: Date.now() + 60 * 60 * 1000,
		createdAt: Date.now(),
		updatedAt: Date.now()
	});

const settle = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);

const member = async (t: Harness) => {
	const user = await createUser(t, { password: PASSWORD });
	return { ...user, cookie: await signIn(t, user.email) };
};

const approvedChange = async (t: Harness) => {
	const user = await member(t);
	await requestChange(t, { cookie: user.cookie });
	await press(t, sent[0]);
	return user;
};

describe('changing the email address', () => {
	it('asks the current address first and moves the account once the new one confirms', async () => {
		const t = harness();
		const user = await member(t);

		const requested = await requestChange(t, { cookie: user.cookie });
		expect([requested.status, await requested.json()]).toEqual([200, { status: true }]);
		expect(sent).toMatchObject([{ to: user.email, subject: de.email.subject.change_approval }]);
		expect(sent[0]?.text).toContain(NEW_EMAIL);

		expect(await press(t, sent[0])).toEqual(APPROVED);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatchObject({
			to: NEW_EMAIL,
			subject: de.email.subject.change_confirmation
		});
		expect(sent[1]?.text).toContain(de.email.change_confirmation.intro);
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });

		expect(await press(t, sent[1])).toEqual(CHANGED);
		expect(await userOf(t, user.id)).toMatchObject({ email: NEW_EMAIL, emailVerified: true });
		expect(await signIn(t, NEW_EMAIL)).toContain('session_token');
	});

	it('changes nothing when a link is only opened', async () => {
		const t = harness();
		const user = await member(t);
		await requestChange(t, { cookie: user.cookie });
		const link = linkOf(sent[0]);

		expect(link.origin + link.pathname).toBe(SITE_URL + PAGE);
		const opened = await t.fetch(`/api/auth/change-email/commit${link.search}`);
		expect(opened.status).toBe(404);
		expect(sent).toHaveLength(1);

		await press(t, sent[0]);
		expect(linkOf(sent[1]).pathname).toBe(PAGE);
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });
	});

	it('takes each link once', async () => {
		const t = harness();
		await approvedChange(t);

		expect(await press(t, sent[0])).toEqual(refused('INVALID_TOKEN'));
		expect(sent.filter((mail) => mail.to === NEW_EMAIL)).toHaveLength(1);

		await press(t, sent[1]);
		expect(await press(t, sent[1])).toEqual(refused('INVALID_TOKEN'));
	});

	it('refuses an expired link and one that a newer request replaced', async () => {
		const t = harness();
		const user = await member(t);
		await requestChange(t, { cookie: user.cookie }, 'first@change.test');
		await requestChange(t, { cookie: user.cookie });

		expect(await press(t, sent[0])).toEqual(refused('INVALID_TOKEN'));
		vi.setSystemTime(Date.now() + 61 * 60 * 1000);
		expect(await press(t, sent[1])).toEqual(refused('INVALID_TOKEN'));
		expect(sent).toHaveLength(2);
	});

	it('answers a taken address like a free one and keeps the account at the last step', async () => {
		const t = harness();
		const user = await member(t);
		const seen = [];
		for (const newEmail of ['free@change.test', 'taken@change.test']) {
			if (newEmail === 'taken@change.test') await createUser(t, { email: newEmail });
			sent = [];
			const response = await requestChange(t, { cookie: user.cookie }, newEmail);
			const approval = sent.map((mail) => ({
				...mail,
				html: undefined,
				text: mail.text?.replaceAll(newEmail, 'NEW').replaceAll(/token=[^\s\]]+/g, 'TOKEN')
			}));
			seen.push([response.status, await response.json(), approval, await press(t, sent[0])]);
		}
		expect(seen[1]).toEqual(seen[0]);
		expect(seen[0]?.[2]).toHaveLength(1);

		expect(await press(t, sent[1])).toEqual(refused('USER_ALREADY_EXISTS'));
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });
	});

	it('treats a visitor as signed out and refuses another member without using up the link', async () => {
		const t = harness();
		const user = await member(t);
		const other = await member(t);
		const visitor = async () => cookiesOf(await t.fetch('/api/auth/sign-in/anonymous', post({})));
		await requestChange(t, { cookie: user.cookie });

		expect(await press(t, sent[0], { cookie: other.cookie })).toEqual(refused('OTHER_ACCOUNT'));
		expect(await press(t, sent[0], { cookie: await visitor() })).toEqual(APPROVED);
		expect(await press(t, sent[1], { cookie: other.cookie })).toEqual(refused('OTHER_ACCOUNT'));
		expect(await press(t, sent[1], { cookie: await visitor() })).toEqual(CHANGED);
	});

	it('carries nothing out for a closed account', async () => {
		const t = harness();
		const user = await approvedChange(t);
		await closeAccount(t, user.id);

		expect(await press(t, sent[1])).toEqual(refused('INVALID_TOKEN'));
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });
	});

	it('reports a mail that could not be sent and keeps the link', async () => {
		const t = harness();
		const user = await member(t);
		await requestChange(t, { cookie: user.cookie });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.mocked(resend.sendEmail).mockRejectedValueOnce(new Error('mail is down'));

		expect((await press(t, sent[0])).status).toBe(500);
		expect(await press(t, sent[0])).toEqual(APPROVED);
	});

	it.each([
		[
			'an account with an unverified address',
			async (t: Harness) => {
				const user = await createUser(t, { password: PASSWORD });
				const cookie = await signIn(t, user.email);
				await t.mutation(components.betterAuth.adapter.updateOne, {
					input: {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: user.id }],
						update: { emailVerified: false }
					}
				});
				return cookie;
			}
		],
		[
			'a visitor',
			async (t: Harness) => cookiesOf(await t.fetch('/api/auth/sign-in/anonymous', post({})))
		],
		[
			'an admin acting as the account',
			async (t: Harness) => {
				const admin = await createUser(t, { role: 'admin', password: PASSWORD });
				const user = await createUser(t);
				return cookiesOf(
					await t.fetch(
						'/api/auth/admin/impersonate-user',
						post({ userId: user.id }, { cookie: await signIn(t, admin.email) })
					)
				);
			}
		]
	])('refuses %s and sends nothing', async (_, signedIn) => {
		const t = harness();
		const cookie = await signedIn(t);
		const token = cookie.match(/session_token=([^;]+)/)?.[1];
		const verified = await member(t);

		const sessions: Array<Record<string, string>> = [
			{ cookie },
			{ authorization: `Bearer ${token}` },
			{ cookie: verified.cookie, authorization: `Bearer ${token}` }
		];
		for (const headers of sessions) {
			const response = await requestChange(t, headers);

			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ code: 'EMAIL_CHANGE_NOT_ALLOWED' });
		}
		expect(sent).toEqual([]);
	});
});

describe('a new password during a change', () => {
	const changePassword = (t: Harness, user: { cookie: string }) =>
		t.fetch(
			'/api/auth/change-password',
			post({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie: user.cookie })
		);
	const resetPassword = async (t: Harness, user: { id: string }) => {
		await openReset(t, user.id);
		return await t.fetch(
			'/api/auth/reset-password',
			post({ token: RESET_TOKEN, newPassword: NEW_PASSWORD })
		);
	};

	it.each([
		['a changed password', 'a requested change', changePassword, 0],
		['a changed password', 'an approved change', changePassword, 1],
		['a reset password', 'a requested change', resetPassword, 0],
		['a reset password', 'an approved change', resetPassword, 1]
	] as const)('%s ends %s', async (_, _stage, setNewPassword, link) => {
		const t = harness();
		const user = await member(t);
		await requestChange(t, { cookie: user.cookie });
		if (link === 1) await press(t, sent[0]);

		expect((await setNewPassword(t, user)).status).toBe(200);

		expect(await press(t, sent[link])).toEqual(refused('INVALID_TOKEN'));
		expect(sent).toHaveLength(link + 1);
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });
	});

	it('a first password ends the change of an account without one', async () => {
		const t = harness();
		const user = await createUser(t);
		const session = await createSession(t, user.id);
		await requestChange(t, { authorization: `Bearer ${session.token}` });
		expect(sent).toHaveLength(1);

		await openReset(t, user.id);
		await t.fetch(
			'/api/auth/reset-password',
			post({ token: RESET_TOKEN, newPassword: NEW_PASSWORD })
		);

		expect(await press(t, sent[0])).toEqual(refused('INVALID_TOKEN'));
	});
});

describe('what moves with the address', () => {
	it('mails no password reset to the address the account has left', async () => {
		const t = harness();
		const user = await approvedChange(t);
		const sendReset = (email: string) =>
			t.mutation(internal.emails.send.sendResetPasswordEmail, {
				email,
				resetUrl: 'https://app.example.com/reset',
				userId: user.id
			});
		await sendReset(user.email);
		expect(sent.at(-1)?.to).toBe(user.email);
		expect(await press(t, sent[1])).toEqual(CHANGED);
		sent = [];

		await sendReset(user.email);
		expect(sent).toEqual([]);
		await sendReset(NEW_EMAIL);
		expect(sent).toMatchObject([{ to: NEW_EMAIL }]);
	});

	it('deletes open password reset links of the account only', async () => {
		const t = harness();
		const user = await approvedChange(t);
		const other = await createUser(t, { password: PASSWORD });
		for (let link = 0; link < 101; link++) await openReset(t, user.id, `token-${link}`);
		await openReset(t, user.id);
		await openReset(t, other.id, 'other-token');
		await press(t, sent[1]);

		const reset = async (token: string) =>
			(await t.fetch('/api/auth/reset-password', post({ token, newPassword: NEW_PASSWORD })))
				.status;
		expect(await reset(RESET_TOKEN)).toBe(400);
		expect(await reset('other-token')).toBe(200);
	});

	it('sends support answers to the new address, also from a thread opened before', async () => {
		const t = harness();
		const user = await member(t);
		const as = async (id: string) =>
			t.withIdentity({ subject: id, sessionId: (await createSession(t, id)).id });
		const { threadId } = await (
			await as(user.id)
		).mutation(api.support.threads.getOrCreateWarmThread, {});
		await requestChange(t, { cookie: user.cookie });
		await press(t, sent[0]);
		await press(t, sent[1]);
		await settle(t);
		sent = [];

		const admin = await createUser(t, { role: 'admin' });
		await (
			await as(admin.id)
		).mutation(api.admin.support.mutations.sendAdminReply, { threadId, prompt: 'Fixed' });
		await settle(t);

		expect(sent.map((mail) => mail.to)).toEqual([NEW_EMAIL]);
	});
});

describe('billing address after a change', () => {
	it('moves the billing customer to the new address', async () => {
		const t = harness();
		const user = await approvedChange(t);
		await press(t, sent[1]);
		await settle(t);

		expect(billing).toEqual([
			{
				url: `https://api.useautumn.com/v1/customers/${user.id}`,
				body: { email: NEW_EMAIL }
			}
		]);
	});

	it('keeps the change and tries again while billing is down', async () => {
		const t = harness();
		billingAnswers = [
			() => {
				throw new TypeError('offline');
			},
			() => new Response(null, { status: 503 })
		];
		const user = await approvedChange(t);

		expect(await press(t, sent[1])).toEqual(CHANGED);
		await settle(t);

		expect(await userOf(t, user.id)).toMatchObject({ email: NEW_EMAIL });
		expect(billing.map(({ body }) => body)).toEqual(Array(3).fill({ email: NEW_EMAIL }));
	});

	it('stops after the last retry', async () => {
		const t = harness();
		billingAnswers = Array(20).fill(() => new Response(null, { status: 503 }));
		await approvedChange(t);
		await press(t, sent[1]);
		await settle(t);

		expect(billing).toHaveLength(6);
	});
});

describe('support answers', () => {
	it('move with the account address and stay at a typed one', async () => {
		const t = harness();
		const user = await member(t);
		const ask = (threadId: string, userEmail: string) =>
			t.run((ctx) =>
				ctx.db.insert('supportThreads', {
					threadId,
					userId: user.id,
					userEmail,
					notificationEmail: userEmail,
					status: 'open',
					createdAt: Date.now(),
					updatedAt: Date.now()
				})
			);
		await ask('account-address', user.email);
		await ask('typed-address', 'desk@change.test');
		const addresses = async () =>
			(await t.run((ctx) => ctx.db.query('supportThreads').take(10))).map(
				({ notificationEmail }) => notificationEmail
			);

		const renamed = await t.fetch(
			'/api/auth/update-user',
			post({ name: 'New Name' }, { cookie: user.cookie })
		);
		expect(renamed.status).toBe(200);
		expect(await addresses()).toEqual([user.email, 'desk@change.test']);

		await requestChange(t, { cookie: user.cookie });
		await press(t, sent[0]);
		expect(await press(t, sent[1])).toEqual(CHANGED);
		expect(await addresses()).toEqual([NEW_EMAIL, 'desk@change.test']);
	});
});
