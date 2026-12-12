import { describe, expect, it } from 'vitest';

import { APP, jobs, users } from './__fixtures__/static-checks/compat-cases';
import {
	COMPAT_CASE_TIMEOUT_MS,
	flatCheckout,
	withLayoutFixture,
	workspaceCheckout
} from './__fixtures__/static-checks/compat-harness';

describe('Convex compatibility across layouts', () => {
	it(
		'passes a flat baseline against a workspace head that only moves files',
		() => {
			withLayoutFixture((fixture) => {
				fixture.checkout(flatCheckout(APP));
				const baseline = fixture.commit('Baseline');
				fixture.checkout(workspaceCheckout(APP));
				fixture.commit('Move');

				const { status, output } = fixture.run();
				expect(status, output).toBe(0);
				expect(output).toContain(
					`convex-consumer-compat: ${baseline.slice(0, 8)} has the flat layout with its functions in src/lib/convex: 2 consumers, 3 scheduler modules.`
				);
				expect(output).toContain(
					'convex-consumer-compat: the working tree has the workspace layout with its functions in packages/backend/convex: 2 consumers, 3 scheduler modules.'
				);
				expect(output).toContain('4 referenced functions still published unchanged.');
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it.each([
		[
			'a deletion',
			{ 'src/lib/convex/users.ts': users(null) },
			'users:viewer: no longer exported',
			'src/routes/+page.ts'
		],
		[
			'a kind change',
			{ 'src/lib/convex/users.ts': users('mutationGeneric') },
			'users:viewer: now a mutation, was a query',
			'src/routes/+page.ts'
		],
		[
			'a visibility change',
			{ 'src/lib/convex/users.ts': users('internalQueryGeneric') },
			'users:viewer: now internal, was public',
			'src/routes/+page.ts'
		],
		[
			'a namespace loss',
			{ 'src/lib/convex/autumn.ts': null },
			'autumn:check: no longer exported',
			'src/routes/+page.ts'
		],
		[
			'a scheduler target loss',
			{ 'src/lib/convex/jobs.ts': jobs(false) },
			'jobs:finish: no longer exported',
			'src/lib/convex/jobs.ts'
		]
	] as const)(
		'fails a workspace head with %s and names the old identifier',
		(_label, change, fate, consumer) => {
			withLayoutFixture((fixture) => {
				fixture.checkout(flatCheckout(APP));
				const baseline = fixture.commit('Baseline');
				const head: Record<string, string> = { ...APP };
				for (const [file, text] of Object.entries(change)) {
					if (text === null) delete head[file];
					else head[file] = text;
				}
				fixture.checkout(workspaceCheckout(head));
				fixture.commit('Head');

				const { status, output } = fixture.run();
				expect(status, output).toBe(1);
				expect(output).toContain(`  ${fate}`);
				expect(output).toContain(`referenced at ${baseline.slice(0, 8)} from ${consumer}`);
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);

	it(
		'fails on a removal the workspace head has not committed',
		() => {
			withLayoutFixture((fixture) => {
				fixture.checkout(flatCheckout(APP));
				const baseline = fixture.commit('Baseline');
				fixture.checkout(workspaceCheckout(APP));
				fixture.commit('Move');
				fixture.edit({ 'packages/backend/convex/users.ts': users(null) });

				const { status, output } = fixture.run();
				expect(status, output).toBe(1);
				expect(output).toContain('  users:viewer: no longer exported');
				expect(output).toContain(`referenced at ${baseline.slice(0, 8)} from src/routes/+page.ts`);
			});
		},
		COMPAT_CASE_TIMEOUT_MS
	);
});
