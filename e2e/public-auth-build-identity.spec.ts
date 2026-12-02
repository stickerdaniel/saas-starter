import { expect } from '@playwright/test';
import { BUILD_IDENTITY_HEADERS } from '../src/lib/server/auth-proxy';
import { test } from './utils/test';

// Cheaper layers rejected because: src/lib/server/auth-proxy.test.ts proves
// what the proxy does with an identity, but only the deployed build shows that
// its auth route read the discovery document the deploy step wrote. No page
// has to open, so the case is request-only.
//
// `/api/auth/ok` is Better Auth's health route: a GET that needs no session and
// writes nothing. The case checks presence alone, because another Worker
// version behind the alias, the failure these headers measure, answers with
// other values.
test('an auth response names its build exactly when the deployment serves the discovery document', async ({
	request
}) => {
	const discovery = await request.get('/.well-known/e2e-config.json');
	expect([200, 404]).toContain(discovery.status());
	const health = await request.get('/api/auth/ok');
	expect(health.status()).toBe(200);
	const present = Object.values(BUILD_IDENTITY_HEADERS).filter(
		(name) => health.headers()[name] !== undefined
	);
	expect(present).toEqual(
		discovery.status() === 200 ? expect.arrayContaining([BUILD_IDENTITY_HEADERS.authUpstream]) : []
	);
});
