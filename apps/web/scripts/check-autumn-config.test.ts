import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { atmn, feature, plan } from 'atmn';
import catalog from '@repo/backend/autumn.config.ts';
import { COMMUNITY_MESSAGES } from '../src/lib/server/pricing';
import { testExecutable } from '@repo/tooling/testing/src/test-executable.ts';

describe('Autumn CLI 2 catalog', () => {
	it('keeps the retired Free version beside the active plans', () => {
		const versions = (catalog.plans as Array<Record<string, unknown>>).map(
			({ plan_id, version_slug, active }) => ({ plan_id, version_slug, active })
		);
		expect(versions).toEqual([
			{ plan_id: 'free', version_slug: 'v1', active: false },
			{ plan_id: 'free', version_slug: 'v2', active: true },
			{ plan_id: 'pro', version_slug: 'v1', active: true }
		]);
	});

	it('defines the feature ids the pricing page and the AI chat read', () => {
		const features = (catalog.features as Array<Record<string, unknown>>).map(
			({ feature_id }) => feature_id
		);
		expect(features).toEqual(expect.arrayContaining([COMMUNITY_MESSAGES, 'ai_chat_messages']));
	});

	it('converts versions, active pointers, prices and allowances to the wire format', () => {
		const messages = feature({
			featureId: 'messages',
			name: 'Messages',
			type: 'metered',
			consumable: true
		});
		const wire = atmn({
			features: [messages],
			plans: [
				plan({
					planId: 'free',
					name: 'Free',
					versionSlug: 'v1',
					active: false,
					autoEnable: false,
					items: [{ featureId: 'messages', included: 3, reset: { interval: 'month' } }]
				}),
				plan({
					planId: 'free',
					name: 'Free',
					versionSlug: 'v2',
					active: true,
					autoEnable: true,
					items: [{ featureId: 'messages', included: 5, reset: { interval: 'month' } }]
				}),
				plan({
					planId: 'pro',
					name: 'Pro',
					versionSlug: 'v1',
					active: true,
					autoEnable: false,
					price: { amount: 10, interval: 'month' },
					items: [{ featureId: 'messages', unlimited: true, reset: { interval: 'month' } }]
				})
			]
		});

		expect(wire.features).toEqual([
			{ feature_id: 'messages', name: 'Messages', type: 'metered', consumable: true }
		]);
		expect(wire.plans).toEqual([
			{
				plan_id: 'free',
				name: 'Free',
				version_slug: 'v1',
				active: false,
				auto_enable: false,
				items: [{ feature_id: 'messages', included: 3, reset: { interval: 'month' } }]
			},
			{
				plan_id: 'free',
				name: 'Free',
				version_slug: 'v2',
				active: true,
				auto_enable: true,
				items: [{ feature_id: 'messages', included: 5, reset: { interval: 'month' } }]
			},
			{
				plan_id: 'pro',
				name: 'Pro',
				version_slug: 'v1',
				active: true,
				auto_enable: false,
				price: { amount: 10, interval: 'month' },
				items: [{ feature_id: 'messages', unlimited: true, reset: { interval: 'month' } }]
			}
		]);
	});

	it('leaves dashboard-managed collections and processor associations unchanged', () => {
		for (const key of ['rewards', 'referral_programs', 'settings', 'webhooks']) {
			expect(catalog).not.toHaveProperty(key);
		}
		// Processor fields are omitted from every feature, plan and price above.
		// CLI 2's public constructor retains its own complete-catalog semantics.
		expect(catalog.skip_deletions).toBe(false);
		expect(catalog.skip_version_deletions).toBe(false);
		expect(catalog.migration).toEqual({ draft: true });
	});

	it('validates without credentials, network access or child processes', () => {
		const script = new URL('./check-autumn-config.ts', import.meta.url).href;
		const result = spawnSync(
			testExecutable('bun'),
			[
				'--eval',
				`
				const deny = () => { throw new Error('Offline validation must not contact Autumn or run a CLI'); };
				globalThis.fetch = deny;
				Bun.spawn = deny;
				Bun.spawnSync = deny;
				const childProcess = await import('node:child_process');
				for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) childProcess.default[key] = deny;
				for (const name of ['node:http', 'node:https']) {
					const module = await import(name);
					module.default.request = deny;
					module.default.get = deny;
				}
				await import(${JSON.stringify(script)});
				console.log('Offline validation passed');
				`
			],
			{
				cwd: fileURLToPath(new URL('..', import.meta.url)),
				encoding: 'utf8',
				env: { ...process.env, AUTUMN_SECRET_KEY: '', AUTUMN_PROD_SECRET_KEY: '' },
				timeout: 15_000
			}
		);
		expect(result.stderr).toBe('');
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('Offline validation passed');
	});

	it('rejects a plan referencing a feature missing from the catalog', () => {
		const directory = mkdtempSync(path.join(tmpdir(), 'autumn-config-'));
		try {
			mkdirSync(path.join(directory, 'scripts'));
			copyFileSync(
				fileURLToPath(new URL('./check-autumn-config.ts', import.meta.url)),
				path.join(directory, 'scripts/check-autumn-config.ts')
			);
			const files = {
				'node_modules/@repo/backend/package.json': '{ "name": "@repo/backend" }\n',
				'node_modules/@repo/backend/autumn.config.ts': `import { atmn, plan } from ${JSON.stringify(import.meta.resolve('atmn'))};
				export default atmn({
					features: [],
					plans: [plan({ planId: 'free', name: 'Free', active: true,
						items: [{ featureId: 'missing', included: 3, reset: { interval: 'month' } }] })]
				});`
			};
			for (const [file, contents] of Object.entries(files)) {
				mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
				writeFileSync(path.join(directory, file), contents);
			}
			const result = spawnSync(testExecutable('bun'), ['scripts/check-autumn-config.ts'], {
				cwd: directory,
				encoding: 'utf8',
				env: { ...process.env, AUTUMN_SECRET_KEY: '', AUTUMN_PROD_SECRET_KEY: '' },
				timeout: 15_000
			});
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain('missing');
			expect(result.stdout).not.toContain('Autumn config validated locally');
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});
