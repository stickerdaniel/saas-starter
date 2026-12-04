// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
	createPrivateCheckout,
	removePrivateCheckout
} from '../packages/tooling/src/private-checkout';

const root = resolve(import.meta.dirname, '..');

// The probe spec and the ownership file it writes live in a private checkout, so neither an
// active E2E run nor a whole-tree check of this checkout sees them.
it('executes public coverage without account setup or teardown credentials', () => {
	const checkout = createPrivateCheckout('public-lifecycle-', root);
	const directory = checkout.directory;
	const web = join(checkout.repository, 'apps', 'web');
	const fixture = join(web, 'e2e', 'public-lifecycle-probe.spec.ts');
	const ownership = join(web, 'e2e', '.auth', 'owned', 'lifecycle-probe');
	try {
		writeFileSync(
			fixture,
			"import { test, expect } from '@playwright/test'; import { mkdirSync } from 'node:fs'; test('secretless public lane', () => { expect(process.env.AUTH_E2E_TEST_SECRET || '').toBe(''); expect(process.env.E2E_OWNERSHIP_RUN_ID).toBeUndefined(); mkdirSync('e2e/.auth/owned/lifecycle-probe', {recursive: true}); });"
		);
		const result = spawnSync(
			'bun',
			['run', 'test:e2e', 'public-lifecycle-probe.spec.ts', '--reporter=json'],
			{
				cwd: web,
				encoding: 'utf8',
				timeout: 30_000,
				env: {
					...process.env,
					CI: 'true',
					PUBLIC_SITE_URL: 'https://preview.example.com',
					PUBLIC_CONVEX_URL: 'http://127.0.0.1:1',
					AUTH_E2E_TEST_SECRET: '',
					E2E_LANE: 'public',
					PLAYWRIGHT_JSON_OUTPUT_NAME: join(directory, 'report.json')
				}
			}
		);
		expect(result.status, result.stderr).toBe(0);
		expect(existsSync(ownership)).toBe(true);
	} finally {
		removePrivateCheckout(checkout);
	}
}, 60_000);
