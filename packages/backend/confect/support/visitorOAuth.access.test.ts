// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';

vi.hoisted(() => {
	process.env.AUTH_GOOGLE_ID = 'google-client-id';
	process.env.AUTH_GOOGLE_SECRET = 'google-client-secret';
});

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const SITE_URL = 'https://visitor-oauth.test';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

const cookieOf = (response: Response) =>
	response.headers
		.getSetCookie()
		.map((header) => header.split(';')[0])
		.join('; ');

const post = (t: Harness, path: string, body: object, cookie: string) =>
	t.fetch(`/api/auth${path}`, {
		method: 'POST',
		headers: { origin: SITE_URL, 'content-type': 'application/json', cookie },
		body: JSON.stringify(body)
	});

async function visitorWithThread(t: Harness) {
	const response = await post(t, '/sign-in/anonymous', {}, '');
	const { user } = (await response.json()) as { user: { id: string } };
	const session = await t.query(components.betterAuth.adapter.findOne, {
		model: 'session',
		where: [{ field: 'userId', value: user.id }]
	});
	const caller = t.withIdentity({
		subject: user.id,
		sessionId: (session as { _id: string })._id
	});
	const { threadId } = await caller.mutation(api.support.threads.createThread, {});
	return { userId: user.id, cookie: cookieOf(response), threadId };
}

const unsignedIdToken = (claims: object) =>
	[{ alg: 'none', typ: 'JWT' }, claims, {}]
		.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
		.join('.');

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'visitor-oauth-test-secret-value');
	const realFetch = globalThis.fetch;
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
		String(input instanceof Request ? input.url : input) === GOOGLE_TOKEN_URL
			? Promise.resolve(
					Response.json({
						access_token: 'google-access-token',
						token_type: 'Bearer',
						expires_in: 3600,
						id_token: unsignedIdToken({
							sub: 'google-ada',
							email: 'ada@gmail.example.com',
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

describe('signing in with Google from a visitor session', () => {
	it('moves the history of the visitor that started the sign-in', async () => {
		const t = harness();
		const starter = await visitorWithThread(t);
		const started = await post(
			t,
			'/sign-in/social',
			{ provider: 'google', callbackURL: '/' },
			starter.cookie
		);
		const { url } = (await started.json()) as { url: string };
		const state = new URL(url).searchParams.get('state') ?? '';
		const other = await visitorWithThread(t);

		const callback = await t.fetch(
			`/api/auth/callback/google?code=google-code&state=${encodeURIComponent(state)}`,
			{ headers: { origin: SITE_URL, cookie: `${cookieOf(started)}; ${other.cookie}` } }
		);

		expect(callback.status).toBe(302);
		const owners = await t.run(async (ctx) =>
			Object.fromEntries(
				(await ctx.db.query('supportThreads').take(100)).map((row) => [row.threadId, row.userId])
			)
		);
		const account = (await t.query(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: 'email', value: 'ada@gmail.example.com' }]
		})) as { _id: string };
		expect(owners).toEqual({
			[starter.threadId]: account._id,
			[other.threadId]: other.userId
		});
	});
});

async function googleRoundTrip(t: Harness, callbackURL: string) {
	const started = await post(t, '/sign-in/social', { provider: 'google', callbackURL }, '');
	const { url } = (await started.json()) as { url: string };
	const state = new URL(url).searchParams.get('state') ?? '';
	return t.fetch(`/api/auth/callback/google?code=google-code&state=${encodeURIComponent(state)}`, {
		headers: { origin: SITE_URL, cookie: cookieOf(started) }
	});
}

describe('registering with Google', () => {
	it.each([
		{ page: '/de/signin?redirectTo=%2Fde%2Fapp', locale: 'de' },
		{ page: `${SITE_URL}/fr/signin`, locale: 'fr' },
		{ page: '/signin', locale: 'en' },
		{ page: '/', locale: 'en' }
	])('stores $locale for a registration that returns to $page', async ({ page, locale }) => {
		const t = harness();

		const callback = await googleRoundTrip(t, page);

		expect(callback.headers.get('location')).toBe(page);
		const account = await t.query(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: 'email', value: 'ada@gmail.example.com' }]
		});
		expect(account).toMatchObject({ locale });
	});

	it('keeps the language of an account that signs in from another page', async () => {
		const t = harness();
		for (const page of ['/de/signin', '/fr/signin']) {
			await googleRoundTrip(t, page);
		}

		const account = await t.query(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: 'email', value: 'ada@gmail.example.com' }]
		});
		expect(account).toMatchObject({ locale: 'de' });
	});
});
