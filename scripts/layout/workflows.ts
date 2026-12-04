import { posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { PathLiteralEdits } from './path-literals.ts';
import type { Edit } from './replacements.ts';

type Filters = ReadonlyMap<string, readonly string[]>;

const EVENTS = ['push', 'pull_request'] as const;

export function pathFilters(text: string): Filters {
	const parsed: unknown = parseYaml(text);
	const on = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'on') : undefined;
	return new Map(
		EVENTS.flatMap((event) => {
			const trigger = typeof on === 'object' && on !== null ? Reflect.get(on, event) : undefined;
			const paths =
				typeof trigger === 'object' && trigger !== null ? Reflect.get(trigger, 'paths') : undefined;
			return Array.isArray(paths) ? [[event, paths.map(String)] as const] : [];
		})
	);
}

function selects(filter: readonly string[], path: string): boolean {
	return filter.reduce(
		(selected, pattern) =>
			pattern.startsWith('!')
				? selected && !posix.matchesGlob(path, pattern.slice(1))
				: selected || posix.matchesGlob(path, pattern),
		false
	);
}

export function filterProblems(
	workflow: string,
	flatFiles: readonly string[],
	place: (path: string) => string | undefined,
	flat: Filters,
	tree: Filters
): string[] {
	return [...flat].flatMap(([event, filter]) =>
		flatFiles.flatMap((file) => {
			const image = place(file);
			if (image === undefined || !selects(filter, file)) return [];
			return selects(tree.get(event) ?? [], image)
				? []
				: [
						`${workflow} ${event}: the flat filter selects ${file}, and the filter of the tree does not select its image ${image}`
					];
		})
	);
}

const line = (indent: number, text: string) => `${' '.repeat(indent)}${text}\n`;
const filter = (from: string, to: readonly string[]): Edit => ({
	all: line(6, from),
	to: to.map((entry) => line(6, entry)).join('')
});
const quotedFilter = (from: string, to: readonly string[]): Edit =>
	filter(
		`- '${from}'`,
		to.map((entry) => `- '${entry}'`)
	);
const plainFilter = (from: string, to: readonly string[]): Edit =>
	filter(
		`- ${from}`,
		to.map((entry) => `- ${entry}`)
	);
const inWeb = (indent: number, run: string): Edit => [
	line(indent, `run: ${run}`),
	line(indent, 'working-directory: apps/web') + line(indent, `run: ${run}`)
];

const WINDOWS_FLAT = String.raw`package\.json|bun\.lock|tsconfig(\.tooling)?\.json|vitest\.tooling\.config\.ts|scripts/vitest-(settings|git-env)\.ts|README\.md|wrangler\.toml|src/app\.html|src/lib/docs/(catalog|starter-pages|types)\.ts|static/manifest\.webmanifest|packages/create-saas-starter/.*|src/lib/config/(legal|site)\.ts|src/lib/content/legal-(content-dates|metadata)\.ts|src/lib/licenses/catalogue\.ts|knowledge-policy\.config\.ts|\.agents/skills/upstream-sync/layout/v3\.ts|\.agents/skills/upstream-sync/scripts/scaffold-marker\.ts|packages/eslint-plugin/src/control-character-policy\.js|src/lib/i18n/language-codes\.generated\.js|scripts/(confect-codegen(\.closure\.test|\.fixtures)?\.ts|dev-cloud(\.test)?\.ts|dev-restart-files\.ts|dev-lockfile\.test\.ts|create-saas-starter\.integration\.test\.ts|template-setup(\.integration\.test|\.test)?\.ts|export-profile\.ts|path-sets\.ts|__fixtures__/template-setup/.*|git-context(\.test)?\.ts|private-checkout\.test\.ts|knowledge-policy/.*|english-policy/.*|third-party-licenses/.*|static-checks(\.test|\.processes\.test|\.knip(-cli|-types)?\.test)?\.ts|svelte-kit-sync-lock(\.test)?\.ts|checkout-lock(\.test)?\.ts|terminal-output\.ts|test-executable\.ts|__fixtures__/static-checks/.*|windows-job(\.ts|-runner\.ps1))`;

const WINDOWS_TREE = String.raw`package\.json|bun\.lock|tsconfig(\.tooling)?\.json|vitest\.tooling\.config\.ts|README\.md|knowledge-policy\.config\.ts|(apps|packages)/[^/]+/package\.json|packages/tooling/tsconfig\.base\.json|packages/create-saas-starter/.*|apps/web/(tsconfig\.json|vite\.config\.ts|wrangler\.toml|src/app\.html|src/env\.ts|src/lib/security/csp\.js|src/lib/content/legal-template\.ts|src/lib/docs/(catalog|starter-pages|types)\.ts|static/manifest\.webmanifest|src/lib/content/legal-(content-dates|metadata)\.ts|src/lib/licenses/catalogue\.ts|src/lib/i18n/language-codes\.generated\.js|scripts/(dev-cloud(\.test)?\.ts|dev-restart-files\.ts|third-party-licenses/.*|svelte-kit-sync-lock(\.test)?\.ts|(module-graph-plugin|css-sources|vitest-sequencer|inline-styles|legal-document|kit-generated-hmr|marketing-fonts|strip-varlock-secrets|dev-ports|build-target|app-version)\.ts))|packages/product-config/src/config/(legal|site)\.ts|packages/eslint-plugin/src/control-character-policy\.js|packages/tooling/src/(vitest-(settings|git-env)\.ts|path-sets\.ts|git-context(\.test)?\.ts|private-checkout(\.test)?\.ts|test-executable\.ts|windows-job(\.ts|-runner\.ps1))|packages/backend/scripts/(confect-codegen(\.closure\.test|\.fixtures)?\.ts|checkout-lock(\.test)?\.ts)|\.agents/skills/upstream-sync/layout/v3\.ts|\.agents/skills/upstream-sync/scripts/scaffold-marker\.ts|scripts/(heavy-suites\.ts|flat-live-source\.ts|flat-specifiers\.ts|dev-lockfile\.test\.ts|create-saas-starter\.integration\.test\.ts|template-setup(\.integration\.test|\.test)?\.ts|export-profile\.ts|workspace-check-layout\.ts|__fixtures__/template-setup/.*|knowledge-policy/.*|english-policy/.*|static-checks(\.test|\.processes\.test|\.knip(-cli|-types)?\.test)?\.ts|terminal-output\.ts|__fixtures__/static-checks/.*)`;

const FLAT_UNIT_SHARDS = ['app', 'tooling']
	.flatMap((project) =>
		Array.from({ length: 12 }, (_, index) =>
			line(10, `- { project: ${project}, shard: ${index + 1}, count: 12 }`)
		)
	)
	.join('');

/** The Vitest projects of each workspace and the shards each gets in `Unit Tests`. */
export const UNIT_SHARDS = [
	['apps/web', 'test:files', 'app', 8],
	['apps/web', 'test:files', 'tooling', 2],
	['packages/backend', 'test:files', 'backend', 6],
	['packages/backend', 'test:files', 'tooling', 1],
	['packages/ui', 'test:files', 'ui', 1],
	['packages/emails', 'test:files', 'emails', 1],
	['packages/emails', 'test:files', 'tooling', 1],
	['packages/tooling', 'test:files', 'tooling', 1],
	['packages/tooling', 'test:files', 'tooling-jsdom', 1],
	['packages/eslint-plugin', 'test:files', 'tooling', 1],
	['.', 'test:root', 'tooling', 8]
] as const;

const TREE_UNIT_SHARDS = UNIT_SHARDS.flatMap(([workspace, script, project, count]) =>
	Array.from({ length: count }, (_, index) =>
		line(
			10,
			`- { workspace: ${workspace}, script: '${script}', project: ${project}, shard: ${index + 1}, count: ${count} }`
		)
	)
).join('');

const CREATOR_ROOT_TESTS =
	'scripts/create-saas-starter.integration.test.ts scripts/create-saas-starter-layout.test.ts scripts/create-saas-starter-marker-format.test.ts scripts/create-saas-starter-release-gate.test.ts scripts/create-saas-starter-workflows.test.ts';

const CREATOR_FILTERS: readonly Edit[] = [
	plainFilter('scripts/check-reduced-export.ts', [
		'scripts/check-reduced-export.ts',
		'scripts/inventory-violations.ts'
	]),
	plainFilter('scripts/create-saas-starter-workflows.test.ts', [
		'scripts/create-saas-starter-workflows.test.ts',
		'scripts/workflow-commands.ts',
		'scripts/workflow-discovery.ts'
	]),
	plainFilter('scripts/vitest-settings.ts', ['packages/tooling/src/vitest-settings.ts']),
	plainFilter('scripts/vitest-git-env.ts', ['packages/tooling/src/vitest-git-env.ts']),
	plainFilter('scripts/git-context.ts', ['packages/tooling/src/git-context.ts']),
	plainFilter('src/app.html', ['apps/web/src/app.html']),
	plainFilter('src/lib/docs/catalog.ts', ['apps/web/src/lib/docs/catalog.ts']),
	plainFilter('src/lib/docs/starter-pages.ts', ['apps/web/src/lib/docs/starter-pages.ts']),
	plainFilter('src/lib/docs/types.ts', ['apps/web/src/lib/docs/types.ts']),
	plainFilter('static/manifest.webmanifest', ['apps/web/static/manifest.webmanifest']),
	plainFilter('scripts/windows-job.ts', ['packages/tooling/src/windows-job.ts']),
	plainFilter('scripts/path-sets.ts', ['packages/tooling/src/path-sets.ts']),
	plainFilter('scripts/test-executable.ts', ['packages/tooling/src/test-executable.ts']),
	plainFilter('src/lib/content/legal-content-dates.ts', [
		'apps/web/src/lib/content/legal-content-dates.ts'
	]),
	plainFilter('src/lib/content/legal-metadata.ts', ['apps/web/src/lib/content/legal-metadata.ts']),
	plainFilter('tsconfig.json', ['tsconfig.json', 'apps/web/tsconfig.json']),
	plainFilter('vite.config.ts', ['apps/web/vite.config.ts']),
	plainFilter('vitest.tooling.config.ts', [
		'vitest.tooling.config.ts',
		'apps/web/scripts/legal-document.ts',
		'apps/web/src/lib/content/legal-template.ts'
	]),
	plainFilter('knip.config.ts', ['knip.config.ts', 'apps/web/knip.config.ts']),
	plainFilter('scripts/windows-job-runner.ps1', ['packages/tooling/src/windows-job-runner.ps1']),
	plainFilter('package.json', [
		'package.json',
		'apps/*/package.json',
		'packages/*/package.json',
		'packages/tooling/tsconfig.base.json',
		'scripts/heavy-suites.ts',
		'scripts/flat-live-source.ts',
		'scripts/flat-specifiers.ts',
		'apps/web/scripts/vitest-sequencer.ts'
	]),
	plainFilter('.github/workflows/windows-process-lifecycle.yml', [
		'.github/workflows/windows-process-lifecycle.yml',
		'.github/workflows/template-setup-windows.yml'
	])
];

const TEMPLATE_SETUP_FILTERS: readonly Edit[] = [
	quotedFilter('scripts/path-sets.ts', ['packages/tooling/src/path-sets.ts']),
	quotedFilter('scripts/test-executable.ts', [
		'packages/tooling/src/test-executable.ts',
		'packages/tooling/src/required.ts',
		'packages/tooling/src/git-context.ts',
		'.agents/skills/upstream-sync/scripts/layout-mapper.ts',
		'.agents/skills/upstream-sync/scripts/load-boundary.ts',
		'.agents/skills/upstream-sync/layout/v3.ts',
		'apps/web/src/lib/content/about.ts',
		'apps/web/src/lib/content/operator.ts',
		'apps/web/src/lib/content/legal-template.ts',
		'apps/web/src/lib/content/legal/about.md',
		'apps/web/src/lib/seo/structured-data.ts'
	]),
	quotedFilter('wrangler.toml', ['apps/web/wrangler.toml']),
	quotedFilter('src/lib/config/legal.ts', ['packages/product-config/src/config/legal.ts']),
	quotedFilter('src/lib/config/site.ts', ['packages/product-config/src/config/site.ts']),
	quotedFilter('src/lib/content/legal-content-dates.ts', [
		'apps/web/src/lib/content/legal-content-dates.ts'
	]),
	quotedFilter('src/lib/content/legal-metadata.ts', ['apps/web/src/lib/content/legal-metadata.ts']),
	quotedFilter('package.json', [
		'package.json',
		'apps/*/package.json',
		'packages/*/package.json',
		'packages/tooling/tsconfig.base.json',
		'tsconfig.tooling.json',
		'vitest.tooling.config.ts',
		'apps/web/scripts/legal-document.ts',
		'packages/tooling/src/vitest-settings.ts',
		'packages/tooling/src/vitest-git-env.ts',
		'scripts/heavy-suites.ts',
		'scripts/flat-live-source.ts',
		'scripts/flat-specifiers.ts',
		'apps/web/scripts/vitest-sequencer.ts'
	])
];

export const WORKFLOW_EDITS: Readonly<Record<string, PathLiteralEdits>> = {
	'.github/actions/e2e-run/action.yml': {
		sha256: '213c43807ed6f156e7e688b07468bd8b914d56f3d0a57dd90f34ce3d4ba218f9',
		edits: [
			inWeb(6, 'bunx playwright install chromium --only-shell'),
			{
				all: 'run: bun scripts/e2e-ci.ts check-policy',
				to: 'run: bun apps/web/scripts/e2e-ci.ts check-policy'
			},
			inWeb(6, 'bun run test:e2e --list --reporter=json'),
			[
				'      run: |\n        if [ "$E2E_LANE" = public ]; then',
				'      working-directory: apps/web\n      run: |\n        if [ "$E2E_LANE" = public ]; then'
			],
			[
				'          results.json\n          inventory.json\n          playwright-report/\n',
				'          apps/web/results.json\n          apps/web/inventory.json\n          apps/web/playwright-report/\n'
			]
		]
	},
	'.github/workflows/create-saas-starter.yml': {
		sha256: '6ea675b664f8dd5c2bf7b9f976df57e36dea26a0acf388c0676d21ec31c8e0ec',
		edits: [
			...CREATOR_FILTERS,
			['      - run: bun svelte-kit sync\n', '      - run: bun run --cwd apps/web kit:sync\n'],
			[
				`      - run: bun vitest --config vitest.tooling.config.ts --run ${CREATOR_ROOT_TESTS}\n`,
				`      - run: bun run test:root ${CREATOR_ROOT_TESTS}\n`
			]
		]
	},
	'.github/workflows/delete-convex-preview.yml': {
		sha256: 'f586bac405a360498da3de06560c9f0c2b96bbcbd51b354ec7b77244cae7f596',
		edits: [
			[
				'run: bun scripts/deploy/delete-preview.ts',
				'run: bun apps/web/scripts/deploy/delete-preview.ts'
			]
		]
	},
	'.github/workflows/e2e-fork-preview.yml': {
		sha256: 'f08c10f1c8acb03740d05fb64418dd8c256f7522c00aa4fd8efd2e527bcb73c9',
		edits: [
			["hashFiles('playwright.config.ts')", "hashFiles('apps/web/playwright.config.ts')"],
			[
				'        run: |\n          set -euo pipefail\n          # Build + Convex preview deploy',
				'        working-directory: apps/web\n        run: |\n          set -euo pipefail\n          # Build + Convex preview deploy'
			],
			{ all: 'run: bun scripts/e2e-ci.ts ', to: 'run: bun apps/web/scripts/e2e-ci.ts ' }
		]
	},
	'.github/workflows/e2e-preview-cf.yml': {
		sha256: 'ef2098ffdb7fd293d2194a56bc3420370c6c14acaeb7858d1f894ca4e73172ba',
		edits: [
			{ all: 'run: bun scripts/e2e-ci.ts ', to: 'run: bun apps/web/scripts/e2e-ci.ts ' },
			[
				'            bun scripts/e2e-ci.ts audit-target ||',
				'            bun apps/web/scripts/e2e-ci.ts audit-target ||'
			],
			[
				'          bun scripts/lighthouse-budget.ts ',
				'          bun apps/web/scripts/lighthouse-budget.ts '
			]
		]
	},
	'.github/workflows/e2e-preview-vercel.yml': {
		sha256: '8c4467c18a1085a7264ae6d57f3e73156fb761883dfc2e6d01edcc177d9ff65a',
		edits: [{ all: 'run: bun scripts/e2e-ci.ts ', to: 'run: bun apps/web/scripts/e2e-ci.ts ' }]
	},
	'.github/workflows/node-container.yml': {
		sha256: '29b0298fe572402aa961a5dcdd7b765fbdf4acd95d2384c22febf21599abe8c6',
		edits: [
			quotedFilter('scripts/validate-node-runtime*', ['apps/web/scripts/validate-node-runtime*']),
			quotedFilter('scripts/check-bundle-budget.ts', ['apps/web/scripts/check-bundle-budget.ts']),
			quotedFilter('scripts/module-graph-plugin.ts', ['apps/web/scripts/module-graph-plugin.ts']),
			quotedFilter('bundle-budget.json', ['apps/web/bundle-budget.json']),
			quotedFilter('src/**', [
				'apps/web/src/**',
				'packages/backend/**',
				'packages/emails/src/**',
				'packages/product-config/src/**',
				'packages/tooling/test-setup/**',
				'packages/ui/src/**'
			]),
			quotedFilter('static/**', ['apps/web/static/**']),
			quotedFilter('package.json', [
				'package.json',
				'apps/*/package.json',
				'packages/*/package.json'
			]),
			quotedFilter('*config*', ['*config*', 'apps/web/*config*', 'packages/*/*config*']),
			quotedFilter('.env*.schema', ['apps/web/.env*.schema', 'packages/backend/.env*.schema']),
			['$PWD/scripts/validate-node-runtime.ts:', '$PWD/apps/web/scripts/validate-node-runtime.ts:']
		]
	},
	'.github/workflows/static-checks.yml': {
		sha256: '42d8fe8b51d2319bbaac4bc680316bea7aa39e1f35304bfd949eb033e1ebb3dc',
		edits: [
			[
				'          bun run confect:codegen\n',
				'          bun run --cwd packages/backend confect:codegen\n'
			],
			{
				all: 'src/lib/convex src/lib/confect/_generated',
				to: 'packages/backend/convex packages/backend/confect/_generated'
			},
			[
				'src/lib/convex or src/lib/confect/_generated differs',
				'packages/backend/convex or packages/backend/confect/_generated differs'
			],
			['Run bun run confect:codegen and', 'Run bun run --cwd packages/backend confect:codegen and'],
			['icons match static/logo.svg', 'icons match apps/web/static/logo.svg'],
			['          bun run generate:logos\n', '          bun run --cwd apps/web generate:logos\n'],
			['--untracked-files=all -- static)', '--untracked-files=all -- apps/web/static)'],
			[
				"hashFiles('src/lib/effect/*.test.ts')",
				"hashFiles('packages/backend/shared/effect/*.test.ts')"
			],
			['        run: bun run test:bun\n', '        run: bun run --cwd packages/backend test:bun\n'],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/workflow-artifacts.test.ts -t',
				'run: bun run test:root scripts/workflow-artifacts.test.ts -t'
			],
			[
				'      - run: bunx playwright install chromium --only-shell\n      - run: bun run check:table-scroll\n      - run: bun run check:streamdown-overlay\n',
				'      - run: bunx playwright install chromium --only-shell\n        working-directory: apps/web\n      - run: bun run --cwd apps/web check:table-scroll\n      - run: bun run --cwd apps/web check:streamdown-overlay\n'
			],
			{
				all: "hashFiles('scripts/check-docs-fixture.ts')",
				to: "hashFiles('apps/web/scripts/check-docs-fixture.ts')"
			},
			inWeb(8, 'bunx playwright install chromium --only-shell'),
			[
				'        run: bun run check:docs-fixture\n',
				'        run: bun run --cwd apps/web check:docs-fixture\n'
			],
			[
				'    name: Unit Tests (${{ matrix.project }} ${{ matrix.shard }}/${{ matrix.count }})',
				'    name: Unit Tests (${{ matrix.workspace }} ${{ matrix.project }} ${{ matrix.shard }}/${{ matrix.count }})'
			],
			[FLAT_UNIT_SHARDS, TREE_UNIT_SHARDS],
			[
				'      - run: bun run test:unit --project=${{ matrix.project }} --shard=${{ matrix.shard }}/${{ matrix.count }}',
				'      - run: bun run --cwd ${{ matrix.workspace }} ${{ matrix.script }} --project=${{ matrix.project }} --shard=${{ matrix.shard }}/${{ matrix.count }}'
			],
			[
				'            /scripts/vitest-settings.ts\n',
				'            /packages/tooling/src/vitest-settings.ts\n'
			],
			[
				'            /packages/eslint-plugin/package.json\n',
				'            /packages/eslint-plugin/package.json\n            /packages/tooling/package.json\n'
			]
		]
	},
	'.github/workflows/template-setup-windows.yml': {
		sha256: '4aada49f2f33cb2ec077f062a60ae7cb2eb78dcfd667b3a7ba52c6589633755e',
		edits: [
			...TEMPLATE_SETUP_FILTERS,
			[
				'      - run: bun vitest --run scripts/template-setup.test.ts scripts/template-setup.integration.test.ts',
				'      - run: bun run test:root scripts/template-setup.test.ts scripts/template-setup.integration.test.ts'
			]
		]
	},
	'.github/workflows/windows-process-lifecycle.yml': {
		sha256: '763273d0f14367bb86355d7557e7cd87c207aca0522c0138c40273e067b288bc',
		edits: [
			{ all: WINDOWS_FLAT, to: WINDOWS_TREE },
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/dev-cloud.test.ts',
				'run: bun run --cwd apps/web test:files scripts/dev-cloud.test.ts'
			],
			[
				"      - if: steps.changes.outputs.run_tests == 'true' && hashFiles('packages/create-saas-starter/package.json') != ''\n        run: bun install --cwd packages/create-saas-starter --frozen-lockfile --ignore-scripts\n",
				''
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/dev-lockfile.test.ts',
				'run: bun run test:root scripts/dev-lockfile.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/static-checks.knip.test.ts',
				'run: bun run test:root scripts/static-checks.knip.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/svelte-kit-sync-lock.test.ts',
				'run: bun run --cwd apps/web test:files scripts/svelte-kit-sync-lock.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/checkout-lock.test.ts',
				'run: bun run --cwd packages/backend test:files scripts/checkout-lock.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/private-checkout.test.ts',
				'run: bun run --cwd packages/tooling test:files src/private-checkout.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/confect-codegen.closure.test.ts',
				'run: bun run --cwd packages/backend test:files scripts/confect-codegen.closure.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/git-context.test.ts',
				'run: bun run --cwd packages/tooling test:files src/git-context.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/third-party-licenses/kit-build.test.ts',
				'run: bun run --cwd apps/web test:files scripts/third-party-licenses/kit-build.test.ts'
			],
			[
				'        shell: bash\n        run: |\n          config=node_modules/.cache/kit-sync-ci/vite.config.mjs',
				'        shell: bash\n        working-directory: apps/web\n        run: |\n          config=node_modules/.cache/kit-sync-ci/vite.config.mjs'
			],
			[
				'          bun svelte-kit sync --config "$config"',
				'          bun run kit:sync --config "$config"'
			],
			[
				'run: bun run --cwd packages/create-saas-starter vitest --run test/process.test.ts',
				'run: bun run --cwd packages/create-saas-starter test:files test/process.test.ts'
			],
			[
				'run: bun vitest --config vitest.tooling.config.ts --run scripts/create-saas-starter.integration.test.ts',
				'run: bun run test:root scripts/create-saas-starter.integration.test.ts'
			]
		]
	}
};
