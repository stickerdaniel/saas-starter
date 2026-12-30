// @vitest-environment node
/// <reference types="vite/client" />
import { hashPassword } from 'better-auth/crypto';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const SITE_URL = 'https://visitor-lifetime.test';
const PASSWORD = 'correct horse battery staple';
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1);
const REQUEST_HEADERS = {
	origin: SITE_URL,
	'content-type': 'application/json',
	'user-agent': 'Lifetime Browser/1.0',
	'x-forwarded-for': '203.0.113.7'
};

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

type SessionRow = {
	_id: string;
	token: string;
	expiresAt: number;
	ipAddress?: string | null;
	userAgent?: string | null;
};

const sessionOf = async (t: Harness, userId: string) =>
	(await t.query(components.betterAuth.adapter.findOne, {
		model: 'session',
		where: [{ field: 'userId', value: userId }]
	})) as SessionRow | null;

const updateSession = (t: Harness, userId: string, update: Partial<SessionRow>) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'session',
			where: [{ field: 'userId', operator: 'eq', value: userId }],
			update
		}
	});

class Browser {
	#jar = new Map<string, { value: string; expiresAt: number }>();

	constructor(readonly t: Harness) {}

	async #send(path: string, init: RequestInit = {}, headers: Record<string, string> = {}) {
		const response = await this.t.fetch(`/api/auth${path}`, {
			...init,
			headers: { ...REQUEST_HEADERS, ...headers, cookie: this.#cookies() }
		});
		return response;
	}

	#cookies() {
		return [...this.#jar]
			.filter(([, { expiresAt }]) => expiresAt > Date.now())
			.map(([name, { value }]) => `${name}=${value}`)
			.join('; ');
	}

	#store(response: Response) {
		for (const header of response.headers.getSetCookie()) {
			const [pair = '', ...attributes] = header.split('; ');
			const separator = pair.indexOf('=');
			const maxAge = attributes.find((attribute) => attribute.startsWith('Max-Age='));
			this.#jar.set(pair.slice(0, separator), {
				value: pair.slice(separator + 1),
				expiresAt: maxAge ? Date.now() + Number(maxAge.slice(8)) * 1000 : Infinity
			});
		}
	}

	async get(path: string, headers?: Record<string, string>) {
		const response = await this.#send(path, {}, headers);
		this.#store(response);
		return response;
	}

	async post(path: string, body: object = {}) {
		const response = await this.#send(path, { method: 'POST', body: JSON.stringify(body) });
		this.#store(response);
		return response;
	}

	async renderOnServer() {
		return this.#send('/convex/token?disableRefresh=true');
	}

	cookieDaysLeft(name = 'session_token') {
		const cookie = [...this.#jar].find(([key]) => key.includes(name))?.[1];
		return cookie ? Math.round((cookie.expiresAt - Date.now()) / DAY) : null;
	}

	shortenSessionCookie(expiresAt: number) {
		for (const [name, cookie] of this.#jar) {
			if (name.includes('session_token')) this.#jar.set(name, { ...cookie, expiresAt });
		}
	}

	async currentUser() {
		const body = (await (await this.get('/get-session')).json()) as { user: { id: string } } | null;
		return body?.user.id ?? null;
	}
}

const rowDaysLeft = async (t: Harness, userId: string) => {
	const row = await sessionOf(t, userId);
	return row ? Math.round((row.expiresAt - Date.now()) / DAY) : null;
};

async function visitorBrowser(t: Harness) {
	const browser = new Browser(t);
	const response = await browser.post('/sign-in/anonymous');
	expect(response.status).toBe(200);
	const { user } = (await response.json()) as { user: { id: string } };
	return { browser, userId: user.id };
}

async function accountBrowser(t: Harness) {
	const email = 'ada@example.com';
	const { userId } = await signInAs(t, 'account', email);
	await t.mutation(components.betterAuth.adapter.deleteMany, {
		input: { model: 'session', where: [{ field: 'userId', operator: 'eq', value: userId }] },
		paginationOpts: { cursor: null, numItems: 10 }
	});
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'account',
			data: {
				userId,
				accountId: userId,
				providerId: 'credential',
				password: await hashPassword(PASSWORD),
				createdAt: Date.now(),
				updatedAt: Date.now()
			}
		}
	});
	const browser = new Browser(t);
	return {
		browser,
		userId,
		signIn: () => browser.post('/sign-in/email', { email, password: PASSWORD })
	};
}

const passDays = (days: number) => vi.setSystemTime(Date.now() + days * DAY);

const openThread = async (t: Harness, userId: string) => {
	const row = await sessionOf(t, userId);
	const caller = t.withIdentity({ subject: userId, sessionId: row!._id });
	return (await caller.mutation(api.support.threads.createThread, {})).threadId;
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: START });
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'visitor-lifetime-test-secret-value');
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe('visitor session lifetime', () => {
	it('starts with 180 days in the row and in the cookie', async () => {
		const t = harness();
		const { browser, userId } = await visitorBrowser(t);

		expect(await rowDaysLeft(t, userId)).toBe(180);
		expect(browser.cookieDaysLeft()).toBe(180);
	});

	it.each([30, 100, 178])('keeps the chat and starts over after %i days', async (days) => {
		const t = harness();
		const { browser, userId } = await visitorBrowser(t);
		const threadId = await openThread(t, userId);

		passDays(days);

		expect(await browser.currentUser()).toBe(userId);
		expect(await rowDaysLeft(t, userId)).toBe(180);
		expect(browser.cookieDaysLeft()).toBe(180);
		const caller = t.withIdentity({
			subject: userId,
			sessionId: (await sessionOf(t, userId))!._id
		});
		await expect(caller.query(api.support.threads.getThread, { threadId })).resolves.toMatchObject({
			_id: threadId
		});
	});

	it('is over on day 181, also for a browser that still sends the cookie', async () => {
		const t = harness();
		const { browser } = await visitorBrowser(t);

		passDays(181);
		browser.shortenSessionCookie(Infinity);

		expect(await browser.currentUser()).toBeNull();
	});

	it('sends one session cookie per renewal', async () => {
		const t = harness();
		const { browser } = await visitorBrowser(t);
		passDays(178);

		const response = await browser.get('/get-session');

		const cookies = response.headers.getSetCookie().filter((c) => c.includes('session_token='));
		expect(cookies).toHaveLength(1);
	});

	it.each([30, 178])(
		'renews row and cookie together when the token comes first after %i days',
		async (days) => {
			const t = harness();
			const { browser, userId } = await visitorBrowser(t);
			passDays(days);

			expect((await browser.get('/convex/token')).status).toBe(200);
			expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([180, 180]);

			expect(await browser.currentUser()).toBe(userId);
			expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([180, 180]);
		}
	);

	it('leaves row and cookie alone when the server renders, then renews both in the browser', async () => {
		const t = harness();
		const { browser, userId } = await visitorBrowser(t);
		passDays(178);

		expect((await browser.renderOnServer()).status).toBe(200);
		expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([2, 2]);

		expect(await browser.currentUser()).toBe(userId);
		expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([180, 180]);
	});

	it('moves a session from before the change to 180 days on the next visit', async () => {
		const t = harness();
		const { browser, userId } = await visitorBrowser(t);
		const expiresAt = Date.now() + 7 * DAY;
		await updateSession(t, userId, { expiresAt });
		browser.shortenSessionCookie(expiresAt);
		passDays(0.5);

		expect(await browser.currentUser()).toBe(userId);

		expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([180, 180]);
	});
});

describe('account session lifetime', () => {
	it('stays at 7 days at sign-in and at a renewal', async () => {
		const t = harness();
		const { browser, userId, signIn } = await accountBrowser(t);
		await signIn();
		expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([7, 7]);

		passDays(3);
		expect(await browser.currentUser()).toBe(userId);

		expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([7, 7]);
	});

	it('gives an account 7 days when a visitor signs in', async () => {
		const t = harness();
		const { browser, userId, signIn } = await accountBrowser(t);
		await browser.post('/sign-in/anonymous');
		passDays(100);

		expect((await signIn()).status).toBe(200);

		expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([7, 7]);
	});

	it.each(['/get-session', '/convex/token'])(
		'gives an account token 7 days when a visitor cookie comes along to %s',
		async (path) => {
			const t = harness();
			const { userId, signIn } = await accountBrowser(t);
			await signIn();
			const { browser } = await visitorBrowser(t);
			passDays(3);

			const { token } = (await sessionOf(t, userId))!;
			const response = await browser.get(path, { authorization: `Bearer ${token}` });

			expect(response.status).toBe(200);
			expect([await rowDaysLeft(t, userId), browser.cookieDaysLeft()]).toEqual([7, 7]);
		}
	);

	it('keeps the sign-up cookie as long as the visitor session it links', async () => {
		vi.stubEnv('CAPABILITY_PROFILE', 'test');
		const browser = new Browser(harness());

		await browser.post('/sign-up/email', {
			email: 'ada@e2e.example.com',
			password: PASSWORD,
			name: 'Ada'
		});

		expect(browser.cookieDaysLeft('sign_up')).toBe(180);
	});
});

describe('request data in a session row', () => {
	const requestData = async (t: Harness, userId: string) => {
		const row = await sessionOf(t, userId);
		return [row?.ipAddress || null, row?.userAgent || null];
	};
	const SENT = [REQUEST_HEADERS['x-forwarded-for'], REQUEST_HEADERS['user-agent']];

	it('is absent for a visitor', async () => {
		const t = harness();
		const { userId } = await visitorBrowser(t);

		expect(await requestData(t, userId)).toEqual([null, null]);
	});

	it.each(['/get-session', '/convex/token'])(
		'leaves an existing visitor row when %s renews it',
		async (path) => {
			const t = harness();
			const { browser, userId } = await visitorBrowser(t);
			const [ipAddress, userAgent] = SENT;
			await updateSession(t, userId, { ipAddress, userAgent });
			passDays(2);

			await browser.get(path);

			expect(await rowDaysLeft(t, userId)).toBe(180);
			expect(await requestData(t, userId)).toEqual([null, null]);
		}
	);

	it('stays for an account, also after a renewal', async () => {
		const t = harness();
		const { browser, userId, signIn } = await accountBrowser(t);
		await signIn();
		expect(await requestData(t, userId)).toEqual(SENT);
		passDays(3);

		await browser.get('/get-session');

		expect(await rowDaysLeft(t, userId)).toBe(7);
		expect(await requestData(t, userId)).toEqual(SENT);
	});
});

describe('cleanup of an empty visitor', () => {
	const cleanUp = (t: Harness) => t.mutation(internal.visitors.cleanup.deleteStaleVisitors, {});

	it('deletes the visitor 7 days after the last visit and lets the browser start a new one', async () => {
		const t = harness();
		const { browser, userId } = await visitorBrowser(t);
		passDays(7.1);
		await cleanUp(t);

		expect((await browser.get('/convex/token')).status).toBe(401);
		expect(await browser.currentUser()).toBeNull();

		const restarted = await browser.post('/sign-in/anonymous');
		expect(restarted.status).toBe(200);
		expect(await browser.currentUser()).not.toBe(userId);
	});

	it.each(['/convex/token', '/get-session'])(
		'keeps the visitor of a tab that only calls %s',
		async (path) => {
			const t = harness();
			const { browser, userId } = await visitorBrowser(t);

			for (let visit = 0; visit < 8; visit++) {
				passDays(2);
				await browser.get(path);
				await cleanUp(t);
			}

			expect(await browser.currentUser()).toBe(userId);
		}
	);

	it('keeps a visitor with a chat for the life of the session', async () => {
		const t = harness();
		const { browser, userId } = await visitorBrowser(t);
		await openThread(t, userId);
		for (const days of [8, 60, 110]) {
			passDays(days);
			await cleanUp(t);
		}

		expect(await browser.currentUser()).toBe(userId);
	});
});
