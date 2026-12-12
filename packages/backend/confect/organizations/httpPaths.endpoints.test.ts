// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	PASSWORD,
	SITE_URL,
	createUser,
	harness,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const signedIn = async (t: Harness) => {
	const user = await createUser(t, { password: PASSWORD });
	const response = await t.fetch('/api/auth/sign-in/email', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: SITE_URL },
		body: JSON.stringify({ email: user.email, password: PASSWORD })
	});
	expect(response.status).toBe(200);
	return response.headers
		.getSetCookie()
		.map((header) => header.split(';')[0])
		.join('; ');
};

describe('organization HTTP endpoints', { timeout: 60_000 }, () => {
	it('answers 404 to a signed-in user for create and list', async () => {
		const t = harness();
		const cookie = await signedIn(t);
		const headers = { cookie, origin: SITE_URL };

		const created = await t.fetch('/api/auth/organization/create', {
			method: 'POST',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify({ name: 'Acme', slug: 'acme' })
		});
		const listed = await t.fetch('/api/auth/organization/list', { headers });

		expect([created.status, listed.status]).toEqual([404, 404]);
	});
});
