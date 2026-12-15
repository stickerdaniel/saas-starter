import { describe, expect, it } from 'vitest';

import {
	APP,
	LAUNCHED_FUNCTIONS,
	launcherCheckout,
	type ConvexConfig
} from './__fixtures__/static-checks/compat-cases';
import {
	COMPAT_CASE_TIMEOUT_MS,
	flatCheckout,
	withLayoutFixture,
	workspaceCheckout
} from './__fixtures__/static-checks/compat-harness';

describe('Convex compatibility with a launcher config', () => {
	const workspaceLine = (revision: string) =>
		`convex-consumer-compat: ${revision} has the workspace layout with its functions in packages/backend/convex: 2 consumers, 3 scheduler modules.`;

	it(
		'passes a move that adds a launcher config, and the next commit that keeps it',
		() => {
			withLayoutFixture((fixture) => {
				fixture.checkout(flatCheckout(APP));
				fixture.commit('Baseline');
				fixture.checkout(launcherCheckout(APP));
				const move = fixture.commit('Move');

				const moved = fixture.run();
				expect(moved.status, moved.output).toBe(0);
				expect(moved.output).toContain(workspaceLine('the working tree'));
				expect(moved.output).toContain('4 referenced functions still published unchanged.');

				fixture.edit({ 'README.md': 'next\n' });
				fixture.commit('Next');

				const next = fixture.run();
				expect(next.status, next.output).toBe(0);
				expect(next.output).toContain(workspaceLine(move.slice(0, 8)));
				expect(next.output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it(
		'passes a head that removes the launcher config of its baseline',
		() => {
			withLayoutFixture((fixture) => {
				fixture.checkout(launcherCheckout(APP));
				const baseline = fixture.commit('Baseline');
				fixture.checkout(workspaceCheckout(APP));
				fixture.commit('Head');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				expect(output).toContain(workspaceLine(baseline.slice(0, 8)));
				expect(output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	const launchedAs =
		(functions: string) =>
		(config: ConvexConfig): ConvexConfig => ({ ...config, functions });

	it.each([
		['./../../packages/backend/convex', undefined, launchedAs('./../../packages/backend/convex')],
		['../../packages/backend/convex/', undefined, launchedAs('../../packages/backend/convex/')],
		[
			'../../packages/backend/a/../convex/',
			undefined,
			launchedAs('../../packages/backend/a/../convex/')
		],
		[
			'beside a backend config without functions',
			({ functions: _functions, ...config }: ConvexConfig) => config,
			undefined
		],
		[
			'beside a backend config with the functions entry /convex/',
			launchedAs('/convex/'),
			undefined
		],
		[
			'with the settings of its backend config in another key order',
			(config: ConvexConfig) => ({
				...config,
				codegen: { staticApi: false, staticDataModel: false }
			}),
			({ functions: _functions, codegen: _codegen, ...settings }: ConvexConfig) => ({
				codegen: { staticDataModel: false, staticApi: false },
				functions: LAUNCHED_FUNCTIONS,
				...settings
			})
		]
	] as const)(
		'accepts a launcher config %s',
		(_label, owner, launcher) => {
			withLayoutFixture((fixture) => {
				fixture.checkout(flatCheckout(APP));
				fixture.commit('Baseline');
				fixture.checkout(launcherCheckout(APP, owner, launcher));
				fixture.commit('Head');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				expect(output).toContain(workspaceLine('the working tree'));
				expect(output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);
});
