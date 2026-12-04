// @vitest-environment node

import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { beforeAll, describe, expect, it } from 'vitest';
import { authPageURL, callbackURLFor } from '../url';
import {
	passwordLinkPurpose,
	withPasswordLinkPurpose
} from '@repo/backend/confect/utils/passwordLinkPurpose.ts';

/**
 * `callbackURLFor` keeps a rule of its own that has to stay inside the one
 * Better Auth enforces, and that containment is a claim about the dependency
 * rather than knowledge of it. This asks the installed dependency instead: each
 * destination goes through the real HTTP handler, where the origin-check
 * middleware sits. Whatever ours sends, the dependency must accept; whatever
 * leaves the origin, both must refuse. Better Auth 1.7 accepts more than ours
 * (fragments, percent escapes in the path), which costs only a deep link.
 *
 * The middleware only runs on a `Request`. Calling `auth.api.signInEmail`
 * directly skips it, which is why the recovery tests next door cannot see any
 * of this.
 */

const BASE = 'https://example.test';

const auth = betterAuth({
	baseURL: BASE,
	secret: 'test-secret-that-is-long-enough-for-signing',
	database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
	emailAndPassword: { enabled: true },
	// Better Auth turns its own origin check off under a test runner
	// (`isTest()` in better-auth/dist/context/create-context.mjs), so without
	// this every destination below is accepted and the comparison is vacuous.
	advanced: { disableOriginCheck: false }
});

/** Whether Better Auth accepts this value in the `callbackURL` field. */
async function betterAuthAccepts(destination: string): Promise<boolean> {
	const response = await auth.handler(
		new Request(`${BASE}/api/auth/sign-in/email`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({
				email: 'nobody@example.test',
				password: 'correct-horse-battery-staple',
				callbackURL: destination
			})
		})
	);

	// Anything other than the callback rejection means the value passed the
	// middleware; the sign-in itself fails on the missing user, which is fine.
	if (response.status !== 403) return true;
	const body = (await response.json()) as { code?: string };
	return body.code !== 'INVALID_CALLBACK_URL';
}

/** Destinations `callbackURLFor` sends unchanged. */
const SENT = [
	'/app',
	'/de/app/settings',
	'/app/settings?tab=billing',
	'/app?redirectTo=%2Fde%2Fapp',
	'/app@work',
	// What `authPageURL` makes of the six characters `encodeURIComponent` leaves
	// alone when it embeds a destination in a parameter.
	'/de/signin?redirectTo=%2Fapp%21x%7Ex%27x%28x%29x%2Ax'
];

/** Destinations that leave the origin. */
const LEAVING = ['//evil.com', '/\\evil.com', '/%2Fevil.com', '/%5Cevil.com'];

describe('callbackURLFor against the installed Better Auth', () => {
	it.each(SENT)('sends %s, which the dependency accepts', async (destination) => {
		expect(callbackURLFor(destination, '/fallback')).toBe(destination);
		await expect(betterAuthAccepts(destination)).resolves.toBe(true);
	});

	it.each(LEAVING)('refuses %s, as the dependency does', async (destination) => {
		expect(callbackURLFor(destination, '/fallback')).toBe('/fallback');
		await expect(betterAuthAccepts(destination)).resolves.toBe(false);
	});
});

/**
 * Run account recovery against the same real handler.
 *
 * The reset callback must pass two separate checks: `redirectTo` when requesting
 * it and `callbackURL` when opening the link (`originCheck` on
 * `/request-password-reset` and `/reset-password/:token` in
 * better-auth/dist/api/routes/password.mjs). Only the dependency itself can
 * establish whether it accepts the wrapper.
 *
 * Capture the email at `sendResetPassword` instead of sending it. No transport
 * runs, and no address can receive anything.
 */
const RECOVERY_EMAIL = 'recovery@example.test';
const RECOVERY_PASSWORD = 'correct-horse-battery-staple';
const RECOVERY_DESTINATION = '/de/app/settings?tab=profile#section';

let capturedResetURL = '';
let resetEmailURL = '';

const recoveryAuth = betterAuth({
	baseURL: BASE,
	secret: 'test-secret-that-is-long-enough-for-signing',
	database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
	emailAndPassword: {
		enabled: true,
		sendResetPassword: async ({ url }) => {
			capturedResetURL = url;
		}
	},
	advanced: { disableOriginCheck: false }
});

/** Request a reset for the recovery account and return the link from its mail. */
async function requestResetLink(redirectTo: string): Promise<string> {
	capturedResetURL = '';
	const requested = await recoveryAuth.handler(
		new Request(`${BASE}/api/auth/request-password-reset`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({ email: RECOVERY_EMAIL, redirectTo })
		})
	);
	// A rejected `redirectTo` would return 403 here, which is the exact failure
	// the callback wrappers must prevent.
	expect(requested.status, await requested.text()).toBe(200);
	return capturedResetURL;
}

/** Read a URL's `redirectTo` value the way the destination page does. */
function carriedDestination(url: string): string | null {
	return new URL(url, BASE).searchParams.get('redirectTo');
}

describe('the reset callback authPageURL builds', () => {
	const resetCallback = authPageURL('/de/reset-password', RECOVERY_DESTINATION);

	beforeAll(async () => {
		const signUp = await recoveryAuth.handler(
			new Request(`${BASE}/api/auth/sign-up/email`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: BASE },
				body: JSON.stringify({
					email: RECOVERY_EMAIL,
					password: RECOVERY_PASSWORD,
					name: 'Recovery Contract'
				})
			})
		);
		expect(signUp.status, await signUp.text()).toBe(200);

		resetEmailURL = await requestResetLink(resetCallback);
	});

	it('is the callback the dependency puts in the mail', () => {
		expect(resetEmailURL).not.toBe('');
		expect(new URL(resetEmailURL).searchParams.get('callbackURL')).toBe(resetCallback);
	});

	it('sends a valid link on to the reset form with token and destination', async () => {
		const response = await recoveryAuth.handler(new Request(resetEmailURL));
		expect(response.status).toBe(302);

		const location = new URL(response.headers.get('location')!);
		expect(location.pathname).toBe('/de/reset-password');
		expect(location.searchParams.get('token')).toBeTruthy();
		expect(carriedDestination(location.href)).toBe(RECOVERY_DESTINATION);
	});

	it('reports a rejected link on the same page, still carrying the destination', async () => {
		const rejected = new URL(resetEmailURL);
		rejected.pathname = rejected.pathname.replace(/[^/]+$/, 'not-a-real-token');

		const response = await recoveryAuth.handler(new Request(rejected));
		expect(response.status).toBe(302);

		const location = new URL(response.headers.get('location')!);
		expect(location.pathname).toBe('/de/reset-password');
		expect(location.searchParams.get('error')).toBe('INVALID_TOKEN');
		// With no token, the hook must unwrap this page instead of letting it end
		// the journey.
		expect(location.searchParams.get('token')).toBeNull();
		expect(carriedDestination(location.href)).toBe(RECOVERY_DESTINATION);
	});

	/**
	 * The set-password mail marks its link so the form can say "set" instead of
	 * "reset". The marker has to survive the same origin check and redirect as
	 * the token, and only the dependency can say whether it does.
	 */
	it.each([
		['set', 'set'],
		['reset', 'reset']
	] as const)('brings a %s link to the form worded as %s', async (purpose, expected) => {
		const response = await recoveryAuth.handler(
			new Request(withPasswordLinkPurpose(resetEmailURL, purpose))
		);
		expect(response.status).toBe(302);

		const location = new URL(response.headers.get('location')!);
		expect(location.pathname).toBe('/de/reset-password');
		expect(location.searchParams.get('token')).toBeTruthy();
		expect(carriedDestination(location.href)).toBe(RECOVERY_DESTINATION);
		expect(passwordLinkPurpose(location.searchParams)).toBe(expected);
	});

	/**
	 * Callbacks the app does not build but Better Auth still accepts: a trusted
	 * absolute URL may carry a fragment, and a caller may already have put a
	 * purpose on the page. The marker has to land in the real query as the only
	 * purpose, or the page reads the old one.
	 */
	it.each([
		[
			'a trusted absolute callback with a fragment',
			`${BASE}/de/reset-password#section`,
			'#section'
		],
		['a relative callback that already says reset', '/de/reset-password?purpose=reset', '']
	])('marks %s as set', async (_, callback, hash) => {
		const link = withPasswordLinkPurpose(await requestResetLink(callback), 'set');
		const response = await recoveryAuth.handler(new Request(link));
		expect(response.status).toBe(302);

		const location = new URL(response.headers.get('location')!);
		expect(location.pathname).toBe('/de/reset-password');
		expect(location.searchParams.get('token')).toBeTruthy();
		expect(location.searchParams.getAll('purpose')).toEqual(['set']);
		expect(passwordLinkPurpose(location.searchParams)).toBe('set');
		expect(location.hash).toBe(hash);
	});

	/**
	 * Only a key that decodes to exactly `purpose` belongs to the marker. A key
	 * named `?purpose`, raw or escaped, is the caller's and has to survive.
	 */
	it.each([
		['raw', `${BASE}/de/reset-password?x=a&?purpose=old`],
		['escaped', `${BASE}/de/reset-password?x=a&%3Fpurpose=old`]
	])('keeps a %s ?purpose key while marking the link as set', async (_, callback) => {
		const link = withPasswordLinkPurpose(await requestResetLink(callback), 'set');
		const response = await recoveryAuth.handler(new Request(link));
		expect(response.status).toBe(302);

		const location = new URL(response.headers.get('location')!);
		expect(location.searchParams.get('token')).toBeTruthy();
		expect(location.searchParams.get('x')).toBe('a');
		expect(location.searchParams.get('?purpose')).toBe('old');
		expect(location.searchParams.getAll('purpose')).toEqual(['set']);
	});
});
