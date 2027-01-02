// @vitest-environment node
import { createEmailVerificationToken } from 'better-auth/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import {
	PASSWORD,
	SITE_URL,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	virtualAuthenticator,
	type Harness
} from './lifecycle.fixtures';

vi.hoisted(() => {
	process.env.AUTH_GOOGLE_ID = 'google-client-id';
	process.env.AUTH_GOOGLE_SECRET = 'google-client-secret';
});

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ACCOUNT_ID = 'google-ada';
const EMAIL = 'ada@gmail.example.com';

const unsignedIdToken = (claims: object) =>
	[{ alg: 'none', typ: 'JWT' }, claims, {}]
		.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
		.join('.');

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	stubAuthEnv();
	const realFetch = globalThis.fetch;
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
		String(input instanceof Request ? input.url : input) === GOOGLE_TOKEN_URL
			? Promise.resolve(
					Response.json({
						access_token: 'google-access-token',
						token_type: 'Bearer',
						expires_in: 3600,
						id_token: unsignedIdToken({
							sub: GOOGLE_ACCOUNT_ID,
							email: EMAIL,
							email_verified: true,
							name: 'Ada'
						})
					})
				)
			: realFetch(input, init)
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

type Active = { user: { id: string }; session: { id: string } };

class Browser {
	readonly cookies = new Map<string, { value: string; persistent: boolean }>();

	constructor(readonly t: Harness) {}

	async send(path: string, body?: object) {
		const response = await this.t.fetch(`/api/auth${path}`, {
			method: body ? 'POST' : 'GET',
			headers: {
				origin: SITE_URL,
				'content-type': 'application/json',
				cookie: [...this.cookies].map(([name, { value }]) => `${name}=${value}`).join('; ')
			},
			...(body ? { body: JSON.stringify(body) } : {})
		});
		for (const header of response.headers.getSetCookie()) {
			const [pair = '', ...attributes] = header.split('; ');
			const [name = '', value = ''] = pair.split(/=(.*)/s);
			const maxAge = attributes.find((attribute) => attribute.startsWith('Max-Age='));
			if (maxAge === 'Max-Age=0') this.cookies.delete(name);
			else this.cookies.set(name, { value, persistent: maxAge !== undefined });
		}
		return response;
	}

	async active() {
		return (await (await this.send('/get-session')).json()) as Active | null;
	}

	cookie(name: string) {
		return [...this.cookies].find(([stored]) => stored.endsWith(`.${name}`))?.[1];
	}
}

const signInWithPassword = (browser: Browser) =>
	browser.send('/sign-in/email', { email: EMAIL, password: PASSWORD });

const startGoogle = async (browser: Browser) => {
	const started = await browser.send('/sign-in/social', { provider: 'google', callbackURL: '/' });
	const { url } = (await started.json()) as { url: string };
	return new URL(url).searchParams.get('state') ?? '';
};

const returnFromGoogle = (browser: Browser, state: string) =>
	browser.send(`/callback/google?code=google-code&state=${encodeURIComponent(state)}`);

const startPasskey = async (browser: Browser, userId: string) => {
	const authenticator = virtualAuthenticator();
	await rawInsert(browser.t, 'passkey', authenticator.storedPasskey(userId));
	const options = await browser.send('/passkey/generate-authenticate-options');
	const { challenge } = (await options.json()) as { challenge: string };
	return () =>
		browser.send('/passkey/verify-authentication', {
			response: authenticator.authenticate(challenge)
		});
};

async function member(t: Harness) {
	const user = await createUser(t, { email: EMAIL, password: PASSWORD });
	const now = Date.now();
	await rawInsert(t, 'account', {
		userId: user.id,
		providerId: 'google',
		accountId: GOOGLE_ACCOUNT_ID,
		createdAt: now,
		updatedAt: now
	});
	return user.id;
}

const endSessionsOf = (t: Harness, userId: string) =>
	t.mutation(components.betterAuth.adapter.deleteMany, {
		input: { model: 'session', where: [{ field: 'userId', operator: 'eq', value: userId }] },
		paginationOpts: { cursor: null, numItems: 100 }
	});

const expireSessionsOf = (t: Harness, userId: string) =>
	t.mutation(components.betterAuth.adapter.updateMany, {
		input: {
			model: 'session',
			where: [{ field: 'userId', operator: 'eq', value: userId }],
			update: { expiresAt: Date.now() - 1000 }
		},
		paginationOpts: { cursor: null, numItems: 100 }
	});

type SignIn = (
	browser: Browser,
	memberId: string,
	endPrevious: () => Promise<unknown>
) => Promise<{ response: Response; userId: string }>;

const SIGN_INS: Record<string, SignIn> = {
	'a password': async (browser, memberId, endPrevious) => {
		await endPrevious();
		return { response: await signInWithPassword(browser), userId: memberId };
	},
	'Google, ended before the start': async (browser, memberId, endPrevious) => {
		await endPrevious();
		const state = await startGoogle(browser);
		return { response: await returnFromGoogle(browser, state), userId: memberId };
	},
	'Google, ended before the return': async (browser, memberId, endPrevious) => {
		const state = await startGoogle(browser);
		await endPrevious();
		return { response: await returnFromGoogle(browser, state), userId: memberId };
	},
	'a passkey, ended before the start': async (browser, memberId, endPrevious) => {
		await endPrevious();
		const answer = await startPasskey(browser, memberId);
		return { response: await answer(), userId: memberId };
	},
	'a passkey, ended before the answer': async (browser, memberId, endPrevious) => {
		const answer = await startPasskey(browser, memberId);
		await endPrevious();
		return { response: await answer(), userId: memberId };
	},
	'the confirmation of an email address': async (browser, _memberId, endPrevious) => {
		const { id, email } = await createUser(browser.t, { emailVerified: false });
		await endPrevious();
		const token = await createEmailVerificationToken(
			process.env.BETTER_AUTH_SECRET ?? '',
			email,
			undefined,
			3600,
			{ userId: id }
		);
		return { response: await browser.send(`/verify-email?token=${token}`), userId: id };
	}
};

async function startSession(browser: Browser, kind: 'member' | 'visitor') {
	await (kind === 'member' ? signInWithPassword(browser) : browser.send('/sign-in/anonymous', {}));
	const active = await browser.active();
	if (!active) throw new Error('Expected the first session to start');
	return active.user.id;
}

describe('signing in with the cookie of an ended session', () => {
	describe.each(Object.entries(SIGN_INS))('through %s', (_path, signIn) => {
		it.each(['member', 'visitor'] as const)('replaces an ended %s session', async (kind) => {
			const t = harness();
			const memberId = await member(t);
			const browser = new Browser(t);
			const previousId = await startSession(browser, kind);

			const { response, userId } = await signIn(browser, memberId, () =>
				endSessionsOf(t, previousId)
			);

			expect(response.status).toBeLessThan(400);
			expect((await browser.active())?.user.id).toBe(userId);
		});
	});

	it('replaces a session that ran out', async () => {
		const t = harness();
		const memberId = await member(t);
		const browser = new Browser(t);
		await expireSessionsOf(t, await startSession(browser, 'member'));

		await signInWithPassword(browser);

		const active = await browser.active();
		expect(active?.user.id).toBe(memberId);
		const rows = await rawRows(t, 'session', 'userId', memberId);
		expect(rows.map((row) => row._id)).toEqual([active?.session.id]);
	});

	it('starts a new visitor session after an ended one', async () => {
		const t = harness();
		const browser = new Browser(t);
		const firstId = await startSession(browser, 'visitor');
		await endSessionsOf(t, firstId);

		const secondId = await startSession(browser, 'visitor');

		expect(secondId).not.toBe(firstId);
	});

	it('keeps an admin signed in after an impersonation that was ended', async () => {
		const t = harness();
		const adminId = await member(t);
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: adminId }],
				update: { role: 'admin' }
			}
		});
		const target = await createUser(t);
		const browser = new Browser(t);
		await signInWithPassword(browser);
		await browser.send('/admin/impersonate-user', { userId: target.id });
		expect((await browser.active())?.user.id).toBe(target.id);
		const state = await startGoogle(browser);
		await endSessionsOf(t, target.id);

		await returnFromGoogle(browser, state);

		expect((await browser.active())?.user.id).toBe(adminId);
		expect(browser.cookie('session_token')?.persistent).toBe(true);
		expect(browser.cookie('dont_remember')).toBeUndefined();
	});
});
