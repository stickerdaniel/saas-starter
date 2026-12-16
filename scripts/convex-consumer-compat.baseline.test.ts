import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { APP, compatibilityFixtureEnv, users } from './__fixtures__/static-checks/compat-cases';
import {
	COMPAT_CASE_TIMEOUT_MS,
	flatCheckout,
	memberManifest,
	withLayoutFixture,
	workspaceCheckout
} from './__fixtures__/static-checks/compat-harness';

describe('Convex compatibility across layouts', () => {
	it.each([
		['strict JSON', memberManifest('@repo/admin')],
		['JSON with a comment and a trailing comma', '{\n\t/* admin */\n\t"name": "@repo/admin",\n}\n'],
		['JSON that holds the name key twice', '{ "name": "@repo/admin", "name": "" }\n']
	])(
		'reads every app that a workspace baseline names, with its manifest in %s',
		(_form, manifest) => {
			withLayoutFixture((fixture) => {
				const admin = {
					'apps/admin/package.json': manifest,
					'apps/admin/src/routes/+page.ts': `import { api } from '@repo/backend/convex/_generated/api';

export const load = () => api.users.settings;
`
				};
				const app = { ...APP, 'src/routes/account/+page.svelte': '<p>Account</p>\n' };
				fixture.checkout({ ...workspaceCheckout(app), ...admin });
				const baseline = fixture.commit('Baseline');
				fixture.checkout({
					...workspaceCheckout({
						...app,
						'src/lib/convex/users.ts': users('queryGeneric').replace(
							/export const settings[^\n]*\n/,
							''
						)
					}),
					...admin
				});
				fixture.commit('Head');

				const { status, output } = fixture.run();
				expect(status, output).toBe(1);
				expect(output).toContain(
					`convex-consumer-compat: ${baseline.slice(0, 8)} has the workspace layout with its functions in packages/backend/convex: 3 consumers, 3 scheduler modules.`
				);
				expect(output).toContain('  users:settings: no longer exported');
				expect(output).toContain(
					`referenced at ${baseline.slice(0, 8)} from apps/admin/src/routes/+page.ts`
				);
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it(
		'reads a baseline without templateSetupVersion as flat',
		() => {
			withLayoutFixture((fixture) => {
				fixture.checkout(
					flatCheckout(APP, ({ templateSetupVersion: _version, ...manifest }) => manifest)
				);
				const baseline = fixture.commit('Baseline');
				fixture.checkout(workspaceCheckout(APP));
				fixture.commit('Move');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				expect(output).toContain(`${baseline.slice(0, 8)} has the flat layout`);
				expect(output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it(
		'keeps baseline install scripts away from the checked repository',
		() => {
			withLayoutFixture((fixture) => {
				const plant =
					"bun -e \"require('node:child_process').spawnSync('git', ['config', 'core.hooksPath', 'planted'])\"";
				fixture.checkout(
					flatCheckout(APP, (manifest) => ({ ...manifest, scripts: { postinstall: plant } }))
				);
				fixture.commit('Baseline');
				fixture.edit({ 'README.md': 'head\n' });
				fixture.commit('Head');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				const hooksPath = spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
					cwd: fixture.repository,
					env: compatibilityFixtureEnv(),
					encoding: 'utf8'
				});
				expect(hooksPath.stdout).toBe('');
				const worktrees = spawnSync('git', ['worktree', 'list', '--porcelain'], {
					cwd: fixture.repository,
					env: compatibilityFixtureEnv(),
					encoding: 'utf8'
				});
				expect(worktrees.stdout.match(/^worktree /gm)).toHaveLength(1);
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it(
		'reads a workspace revision by the convex.json of its member, not one below it',
		() => {
			withLayoutFixture((fixture) => {
				const nested = {
					'packages/backend/scripts/__fixtures__/alt/convex.json': '{ "functions": "./" }\n',
					'packages/backend/scripts/__fixtures__/alt/alt.ts': 'export const alt = 1;\n'
				};
				fixture.checkout({ ...workspaceCheckout(APP), ...nested });
				const baseline = fixture.commit('Baseline');
				fixture.edit({ 'README.md': 'head\n' });
				fixture.commit('Head');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				expect(output).toContain(
					`${baseline.slice(0, 8)} has the workspace layout with its functions in packages/backend/convex`
				);
				expect(output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it.each([
		[
			'a hidden directory that a wildcard matches',
			{
				'packages/.hidden/package.json': memberManifest('@repo/hidden'),
				'packages/.hidden/convex.json': '{ "functions": "./" }\n',
				'packages/.hidden/src/stray.ts': 'export const stray = 1;\n'
			}
		],
		[
			'a directory whose manifest has no name',
			{
				'packages/fixture/package.json': '{ "type": "module" }\n',
				'packages/fixture/convex.json': '{ "functions": "./" }\n',
				'packages/fixture/src/stray.ts': 'export const stray = 1;\n'
			}
		],
		[
			'a directory whose manifest has an empty name',
			{
				'packages/fixture/package.json': '{ "name": "" }\n',
				'packages/fixture/convex.json': '{ "functions": "./" }\n',
				'packages/fixture/src/stray.ts': 'export const stray = 1;\n'
			}
		]
	])(
		'takes no workspace member from %s',
		(_title, stray) => {
			withLayoutFixture((fixture) => {
				fixture.checkout(flatCheckout(APP));
				fixture.commit('Baseline');
				fixture.checkout({ ...workspaceCheckout(APP), ...stray });
				fixture.commit('Move');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				expect(output).toContain(
					'convex-consumer-compat: the working tree has the workspace layout with its functions in packages/backend/convex: 2 consumers, 3 scheduler modules.'
				);
				expect(output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);
});
