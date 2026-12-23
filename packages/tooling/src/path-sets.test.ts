import { describe, expect, it } from 'vitest';
import { FLAT_TREE, inPathSets, type Tree } from './path-sets';

const workspaceTree: Tree = {
	layout: 'workspace',
	workspaces: [
		'',
		'apps/web/',
		'packages/backend/',
		'packages/ui/',
		'packages/emails/',
		'packages/product-config/',
		'packages/tooling/',
		'packages/eslint-plugin/',
		'packages/create-saas-starter/'
	]
};
const inTests = (tree: Tree) => (path: string) => inPathSets(tree, path, ['tests']);

describe('the tests set', () => {
	it('removes tests, E2E and their support, and keeps the browser fixture harnesses', () => {
		const paths = {
			'e2e/public-a11y.spec.ts': true,
			'playwright.config.ts': true,
			'.github/actions/e2e-run/action.yml': true,
			'.github/workflows/reduced-export.yml': true,
			'.github/workflows/windows-process-lifecycle.yml': true,
			'.github/workflows/static-checks.yml': false,
			'.github/workflows/unit-tests.yml': true,
			'eslint/without-type-information.ts': true,
			'packages/create-saas-starter/test/target.test.ts': true,
			'scripts/check-reduced-export.ts': true,
			'scripts/export-profile.ts': false,
			'src/lib/confect/admin/auditLog/queries.test.ts': true,
			'scripts/__fixtures__/static-checks/private-checkout.ts': true,
			'src/lib/confect/admin/journey/journeyStore.fixtures.ts': true,
			'src/lib/components/tables/test-fixtures/TableScrollHarness.svelte': false,
			'src/lib/effect/vitest.ts': false,
			'scripts/static-checks.ts': false
		};

		expect(
			Object.fromEntries(Object.keys(paths).map((path) => [path, inTests(FLAT_TREE)(path)]))
		).toEqual(paths);
	});

	it('keeps a Confect declaration of the backend workspace and removes a spec of the UI workspace', () => {
		expect(
			[
				'eslint/without-type-information.ts',
				'packages/backend/confect/__goldens__/http-responses.json',
				'packages/backend/confect/__goldens__/registrations.json',
				'packages/backend/confect/admin/auditLog/queries.spec.ts',
				'packages/backend/confect/admin/auditLog/queries.test.ts',
				'packages/backend/convex/schema.spec.ts',
				'packages/ui/src/components/ui/button/button.spec.ts',
				'packages/ui/confect/x.spec.ts',
				'packages/voice/src/x.spec.ts',
				'scripts/check-workspace-graph.ts'
			].filter(inTests(workspaceTree))
		).toEqual([
			'eslint/without-type-information.ts',
			'packages/backend/confect/__goldens__/registrations.json',
			'packages/backend/confect/admin/auditLog/queries.test.ts',
			'packages/backend/convex/schema.spec.ts',
			'packages/ui/src/components/ui/button/button.spec.ts',
			'packages/ui/confect/x.spec.ts',
			'packages/voice/src/x.spec.ts'
		]);
	});
});
