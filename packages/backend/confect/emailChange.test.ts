// @vitest-environment node
import type { SendEmailOptions } from '@convex-dev/resend';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import de from '@repo/product-config/src/i18n/de.json';
import {
	PASSWORD,
	SITE_URL,
	createUser,
	harness,
	rawRows,
	stubAuthEnv,
	type Harness
} from './account/lifecycle.fixtures';
import { components } from '../convex/_generated/api';
import { resend } from './emails/resend';

const NEW_EMAIL = 'ada.new@change.test';
const PAGE = '/de/email-change';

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

const openLink = async (t: Harness, mail: SendEmailOptions | undefined) => {
	const link = mail?.text?.match(/https:\/\/\S+verify-email[^\s\]]+/)?.[0];
	if (!link) throw new Error('the mail carries no link');
	const url = new URL(link);
	const response = await t.fetch(url.pathname + url.search);
	return response.headers.get('location');
};

const userOf = async (t: Harness, id: string) => (await rawRows(t, 'user', '_id', id))[0];

const settle = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);

const member = async (t: Harness) => {
	const user = await createUser(t, { password: PASSWORD });
	return { ...user, cookie: await signIn(t, user.email) };
};

const approvedChange = async (t: Harness) => {
	const user = await member(t);
	await requestChange(t, { cookie: user.cookie });
	await openLink(t, sent[0]);
	return user;
};

describe('changing the email address', () => {
	it('asks the current address first and moves the account on the link to the new one', async () => {
		const t = harness();
		const user = await member(t);

		expect((await requestChange(t, { cookie: user.cookie })).status).toBe(200);
		expect(sent).toMatchObject([{ to: user.email, subject: de.email.subject.change_approval }]);
		expect(sent[0]?.text).toContain(NEW_EMAIL);

		expect(await openLink(t, sent[0])).toBe(PAGE);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatchObject({
			to: NEW_EMAIL,
			subject: de.email.subject.change_confirmation
		});
		expect(sent[1]?.text).toContain(de.email.change_confirmation.intro);
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });

		expect(await openLink(t, sent[1])).toBe(`${PAGE}?changed=true`);
		expect(await userOf(t, user.id)).toMatchObject({ email: NEW_EMAIL, emailVerified: true });
		expect(await signIn(t, NEW_EMAIL)).toContain('session_token');
	});

	it('reports a used and an expired link to the page', async () => {
		const t = harness();
		await approvedChange(t);
		await openLink(t, sent[1]);

		expect(await openLink(t, sent[1])).toBe(`${PAGE}?changed=true&error=INVALID_TOKEN`);

		const other = await member(t);
		await requestChange(t, { cookie: other.cookie }, 'late@change.test');
		vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
		expect(await openLink(t, sent[2])).toBe(`${PAGE}?error=TOKEN_EXPIRED`);
		expect(await userOf(t, other.id)).toMatchObject({ email: other.email });
	});

	it('keeps the account when the new address was taken in the meantime', async () => {
		const t = harness();
		const user = await approvedChange(t);
		await createUser(t, { email: NEW_EMAIL });

		expect(await openLink(t, sent[1])).toBe(`${PAGE}?changed=true&error=USER_ALREADY_EXISTS`);
		expect(await userOf(t, user.id)).toMatchObject({ email: user.email });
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

describe('billing address after a change', () => {
	it('moves the billing customer to the new address', async () => {
		const t = harness();
		const user = await approvedChange(t);
		await openLink(t, sent[1]);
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

		expect(await openLink(t, sent[1])).toBe(`${PAGE}?changed=true`);
		await settle(t);

		expect(await userOf(t, user.id)).toMatchObject({ email: NEW_EMAIL });
		expect(billing.map(({ body }) => body)).toEqual(Array(3).fill({ email: NEW_EMAIL }));
	});

	it('stops after the last retry', async () => {
		const t = harness();
		billingAnswers = Array(20).fill(() => new Response(null, { status: 503 }));
		await approvedChange(t);
		await openLink(t, sent[1]);
		await settle(t);

		expect(billing).toHaveLength(6);
	});
});
