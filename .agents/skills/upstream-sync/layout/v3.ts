/**
 * The version 3 layout: where each path of the flat tree lands in the workspace tree, and which
 * workspace owns it.
 *
 * A rule whose `from` ends in `/` moves a directory with every path below it; any other rule
 * moves one file. The longest matching rule wins, so a file rule overrides its directory.
 * `to: null` deletes the path. A product adds rules for its own roots in
 * `.upstream-sync.layout.ts` and never edits this table.
 */
import { spawnSync } from 'node:child_process';
import { posix } from 'node:path';

export const WORKSPACES = {
	web: { root: 'apps/web/', name: '@repo/web' },
	backend: { root: 'packages/backend/', name: '@repo/backend' },
	ui: { root: 'packages/ui/', name: '@repo/ui' },
	emails: { root: 'packages/emails/', name: '@repo/emails' },
	'product-config': { root: 'packages/product-config/', name: '@repo/product-config' },
	tooling: { root: 'packages/tooling/', name: '@repo/tooling' },
	'eslint-plugin': { root: 'packages/eslint-plugin/', name: 'eslint-plugin-saas-starter' },
	'create-saas-starter': { root: 'packages/create-saas-starter/', name: 'create-saas-starter' },
	root: { root: '', name: null }
} as const satisfies Record<string, { readonly root: string; readonly name: string | null }>;

export type StarterWorkspace = keyof typeof WORKSPACES;

/** A starter workspace, or a name a product picks for one of its own roots. */
export type Owner = StarterWorkspace | (string & {});

export interface MoveRule<O extends Owner = Owner> {
	readonly from: string;
	readonly to: string | null;
	readonly owner: O;
}

/**
 * Who may import whom. Every workspace may also reach `SHARED_EDGES`, the lint rules and the
 * repository tools, for development. No workspace may read the root, which is no package; the
 * root may read every workspace by a relative path.
 */
export const ALLOWED_EDGES = {
	'product-config': [],
	ui: [],
	emails: ['ui', 'product-config'],
	backend: ['emails', 'product-config'],
	web: ['backend', 'ui', 'emails', 'product-config'],
	tooling: [],
	'eslint-plugin': [],
	'create-saas-starter': [],
	root: [
		'web',
		'backend',
		'ui',
		'emails',
		'product-config',
		'tooling',
		'eslint-plugin',
		'create-saas-starter'
	]
} as const satisfies Record<StarterWorkspace, readonly StarterWorkspace[]>;

export const SHARED_EDGES = [
	'eslint-plugin',
	'tooling'
] as const satisfies readonly StarterWorkspace[];

type Reachable<W extends StarterWorkspace> =
	W | (typeof ALLOWED_EDGES)[W][number] | (typeof SHARED_EDGES)[number];

/** An edge the dependency rule allows from one starter workspace to another. */
export type AllowedEdge = {
	[W in StarterWorkspace]: readonly [W, Reachable<W>];
}[StarterWorkspace];

export function isStarterWorkspace(owner: Owner): owner is StarterWorkspace {
	return Object.hasOwn(WORKSPACES, owner);
}

export function isAllowedEdge(from: StarterWorkspace, to: StarterWorkspace): boolean {
	const reachable: readonly StarterWorkspace[] = [from, ...SHARED_EDGES, ...ALLOWED_EDGES[from]];
	return reachable.includes(to);
}

/** The starter workspace whose directory holds `path` in the workspace tree. */
export function workspaceAt(path: string): StarterWorkspace {
	const holders = (Object.keys(WORKSPACES) as StarterWorkspace[]).filter((workspace) =>
		path.startsWith(WORKSPACES[workspace].root)
	);
	return holders.reduce((longest, workspace) =>
		WORKSPACES[workspace].root.length > WORKSPACES[longest].root.length ? workspace : longest
	);
}

/**
 * A package of a product that the product's extension declares: its own owner, its directory in
 * the workspace tree, its package name, the owners it may import, and the starter workspaces that
 * may import it.
 */
export interface ProductWorkspace {
	readonly owner: string;
	readonly root: `${string}/`;
	readonly name: string;
	readonly reaches: readonly Owner[];
	readonly reachedBy: readonly StarterWorkspace[];
}

type Holder = { readonly owner: Owner; readonly root: string };

function holders(workspaces: readonly ProductWorkspace[]): Holder[] {
	return [
		...(Object.keys(WORKSPACES) as StarterWorkspace[])
			.filter((workspace) => workspace !== 'root')
			.map((owner) => ({ owner, root: WORKSPACES[owner].root })),
		...workspaces
	];
}

/** The owner whose root holds `path` most closely, among the starter and the product workspaces. */
export function ownerAt(path: string, workspaces: readonly ProductWorkspace[] = []): Owner {
	const holding = holders(workspaces).filter(({ root }) => path.startsWith(root));
	return holding.reduce<Holder>(
		(deepest, holder) => (holder.root.length > deepest.root.length ? holder : deepest),
		{ owner: 'root', root: '' }
	).owner;
}

export function isRepositoryPath(path: string): boolean {
	if (path === '') return true;
	if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) return false;
	const parts = (path.endsWith('/') ? path.slice(0, -1) : path).split('/');
	return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * Why `rule` cannot stand in a table, or `undefined` when it can. A rule lands in its own owner's
 * root and covers no root of another owner; an owner that no workspace declares lands at the root.
 */
export function ruleProblem(
	rule: MoveRule,
	workspaces: readonly ProductWorkspace[] = []
): string | undefined {
	if (rule.from === '' || !isRepositoryPath(rule.from)) {
		return `"${rule.from}" is no repository path`;
	}
	if (rule.to === null) return undefined;
	const to = rule.to;
	if (!isRepositoryPath(to)) {
		return `${rule.from} moves to "${to}", which is no repository path`;
	}
	if (rule.from.endsWith('/') !== (to === '' || to.endsWith('/'))) {
		return `${rule.from} moves a directory onto a file or a file onto a directory`;
	}
	const declared =
		isStarterWorkspace(rule.owner) || workspaces.some(({ owner }) => owner === rule.owner);
	const lands = ownerAt(to, workspaces);
	const expected = declared ? rule.owner : 'root';
	if (lands !== expected)
		return `${rule.from} is owned by ${rule.owner} but lands in ${lands} at ${to}`;
	if (!rule.from.endsWith('/')) return undefined;
	const covered = holders(workspaces).find(
		(holder) => holder.root !== to && holder.root.startsWith(to) && holder.owner !== rule.owner
	);
	return covered
		? `${rule.from} is owned by ${rule.owner} but covers ${covered.root} of ${covered.owner} at ${to}`
		: undefined;
}

type Root<W extends StarterWorkspace> = (typeof WORKSPACES)[W]['root'];

function directory<W extends StarterWorkspace>(
	owner: W,
	from: `${string}/`,
	to: `${Root<W>}${string}/`
): MoveRule<W> {
	return { from, to, owner };
}

function files<W extends StarterWorkspace>(
	owner: W,
	from: `${string}/` | '',
	to: `${Root<W>}${string}/` | Root<W>,
	names: readonly string[]
): Array<MoveRule<W>> {
	return names.map((name) => ({ from: from + name, to: to + name, owner }));
}

function file<W extends StarterWorkspace>(
	owner: W,
	from: string,
	to: `${Root<W>}${string}`
): MoveRule<W> {
	return { from, to, owner };
}

function stay<W extends StarterWorkspace>(owner: W, paths: readonly string[]): Array<MoveRule<W>> {
	return paths.map((path) => ({ from: path, to: path, owner }));
}

/** `eslint.config.js` names the same seven as `EFFECT_LEAF_MODULES`; forks copy them as one set. */
export const EFFECT_LEAF_SET = [
	'src/lib/effect/errors.ts',
	'src/lib/effect/retry.ts',
	'src/lib/effect/timeout.ts',
	'src/lib/effect/lifetime.ts',
	'src/lib/effect/scheduler.ts',
	'src/lib/effect/clock.ts',
	'src/lib/effect/testing.ts'
] as const;

const BACKEND_SHARED = [
	'effect/errors.ts',
	'effect/errors.test.ts',
	'effect/retry.ts',
	'effect/retry.test.ts',
	'effect/timeout.ts',
	'effect/timeout.test.ts',
	'effect/lifetime.ts',
	'effect/lifetime.test.ts',
	'effect/scheduler.ts',
	'effect/scheduler.test.ts',
	'effect/clock.ts',
	'effect/clock.test.ts',
	'effect/testing.ts',
	'effect/vitest.ts',
	'effect/schema.ts',
	'effect/schema.test.ts',
	'chat/core/types.ts',
	'chat/core/tool-error-redaction.ts',
	'chat/core/tool-error-redaction.test.ts',
	'chat/core/stream-materialization.ts',
	'uploads/consumers.ts',
	'uploads/model-capabilities.ts',
	'uploads/profiles.ts',
	'uploads/profiles.test.ts',
	'uploads/transfer.ts',
	'dev/features.ts',
	'dev/features.test.ts',
	'dev/notice.ts',
	'dev/notice.test.ts',
	'mcp/capabilities.ts',
	'shared/support-page-route.ts',
	'shared/support-page-route.test.ts',
	'shared/support-app-version.ts',
	'shared/support-app-version.test.ts',
	'schemas/password.ts',
	'content/authored-template.ts',
	'content/authored-template.test.ts'
];

const BACKEND_SCRIPTS = [
	'checkout-lock.ts',
	'checkout-lock.test.ts',
	'confect-codegen.ts',
	'confect-codegen.test.ts',
	'confect-codegen.closure.test.ts',
	'confect-codegen.fixtures.ts',
	'confect-dev.ts',
	'confect-dev.test.ts',
	'confect-dev-lost-events.test.ts',
	'confect-parity.ts',
	'confect-parity.test.ts',
	'confect-row-parity.ts',
	'convex-goldens.ts',
	'convex-goldens.test.ts',
	'convex-references.ts',
	'convex-references.test.ts',
	'convex-surface.ts',
	'convex-surface.test.ts',
	'convex-unused-functions.ts',
	'convex-unused-functions.test.ts',
	'convex-vite-backend-exit.test.ts',
	'convex-vite-binary-download.test.ts',
	'convex-vite-deploy.test.ts',
	'convex-vite-env-order.test.ts',
	'convex-vite-startup-status.test.ts',
	'generate-authored-content.ts',
	'generate-authored-content.test.ts',
	'generate-convex.ts',
	'local-convex-binary.ts',
	'local-convex-env.ts',
	'test-backend-exit.ts'
];

const ROOT_SCRIPTS = [
	'AGENTS.md',
	'bun-dotenv-loader.test.ts',
	'bun-pin.ts',
	'bun-pin.test.ts',
	'check-english.ts',
	'check-english.test.ts',
	'check-pr-title.ts',
	'check-pr-title.test.ts',
	'check-reduced-export.ts',
	'check-regression-guard.ts',
	'check-regression-guard.test.ts',
	'convex-consumer-compat.ts',
	'convex-consumer-compat.baseline.test.ts',
	'convex-consumer-compat.launcher.test.ts',
	'convex-consumer-compat.test.ts',
	'convex-consumer-compat.workspace-head.test.ts',
	'convex-usage.test.ts',
	'create-saas-starter-layout.test.ts',
	'create-saas-starter-marker-format.test.ts',
	'create-saas-starter-release-gate.test.ts',
	'create-saas-starter-workflows.test.ts',
	'create-saas-starter.integration.test.ts',
	'create-worktree.ts',
	'dependency-patches.test.ts',
	'dev-lockfile.test.ts',
	'dev-lockfile-notice.test.ts',
	'docs-source-links.test.ts',
	'e2e-workflow.test.ts',
	'export-profile.ts',
	'export-profile.test.ts',
	'github-expression.ts',
	'path-sets.contract.test.ts',
	'playwright-lifecycle.test.ts',
	'prune-worktrees.ts',
	'prune-worktrees.test.ts',
	'renovate-holds.test.ts',
	'static-checks.ts',
	'static-checks.test.ts',
	'static-checks.compat-contract.test.ts',
	'static-checks.compat.test.ts',
	'static-checks.format-paths.test.ts',
	'static-checks.format-project.test.ts',
	'static-checks.format-scope.test.ts',
	'static-checks.format.test.ts',
	'static-checks.knip-cli.test.ts',
	'static-checks.knip-types.test.ts',
	'static-checks.knip.test.ts',
	'static-checks.processes.test.ts',
	'tailwind-source-scan.test.ts',
	'template-setup.ts',
	'template-setup.test.ts',
	'template-setup.integration.test.ts',
	'terminal-output.ts',
	'terminal-output.test.ts',
	'transient-source-producers.test.ts',
	'upstream-report-scope.ts',
	'upstream-report-scope.test.ts',
	'upstream-report-scope.contract.test.ts',
	'vitest-sequencer.contract.test.ts',
	'workflow-artifacts.test.ts',
	'workflow-release-downloads.test.ts'
];

const TOOLING_SCRIPTS = [
	'git-context.ts',
	'git-context.test.ts',
	'git-context.staged-files.test.ts',
	'path-sets.ts',
	'path-sets.test.ts',
	'private-checkout.test.ts',
	'required.ts',
	'test-executable.ts',
	'vitest-git-env.ts',
	'vitest-settings.ts',
	'windows-job.ts',
	'windows-job-runner.ps1'
];

const WEB_SCRIPTS = [
	'app-version.ts',
	'avatar-inline-route.contract.test.ts',
	'backend-latency.ts',
	'backend-latency.test.ts',
	'build-target.ts',
	'build.ts',
	'build.test.ts',
	'cf-deploy.ts',
	'cf-prod-deploy.ts',
	'check-autumn-config.ts',
	'check-autumn-config.test.ts',
	'check-build-output.ts',
	'check-build-output.test.ts',
	'check-bundle-budget.ts',
	'check-bundle-budget.test.ts',
	'check-docs-fixture.ts',
	'check-streamdown-overlay.ts',
	'check-table-scroll.ts',
	'convex-vite-secret-logging.test.ts',
	'css-sources.ts',
	'deploy.ts',
	'dev-cloud.ts',
	'dev-cloud.test.ts',
	'dev-convex-cloud.ts',
	'dev-convex-cloud.test.ts',
	'dev-ports.ts',
	'dev-ports.test.ts',
	'dev-restart-files.ts',
	'dev-test-isolation.test.ts',
	'dev-test-launch.test.ts',
	'dev-test.ts',
	'dev.ts',
	'docs-fixture.ts',
	'docs-fixture.test.ts',
	'docs-fixture.vite.config.ts',
	'e2e-backend-readiness.test.ts',
	'e2e-ci.ts',
	'e2e-ci.fixtures.ts',
	'e2e-ci.test.ts',
	'e2e-convex-url.test.ts',
	'e2e-request-evidence.test.ts',
	'e2e-signing-key.test.ts',
	'env-schema-parity.contract.test.ts',
	'env-schema-parity.test.ts',
	'fixture-browser.ts',
	'fixture-browser.test.ts',
	'generate-desk-computer.ts',
	'generate-desk-computer.test.ts',
	'generate-logos.ts',
	'generate-logos.test.ts',
	'generate-og-image-url.ts',
	'i18n-orphan-keys.test.ts',
	'i18n-primitive-keys.test.ts',
	'i18n-used-keys.test.ts',
	'inline-styles.ts',
	'kit-generated-hmr.ts',
	'kit-generated-hmr.test.ts',
	'legal-document.ts',
	'legal-document.test.ts',
	'lighthouse-budget.ts',
	'lighthouse-budget.test.ts',
	'locale-parity.test.ts',
	'locale-register.test.ts',
	'local-convex-deploy-timeout.test.ts',
	'log-safe-origin.test.ts',
	'marketing-fonts.ts',
	'marketing-fonts.test.ts',
	'model-eval.ts',
	'module-graph-plugin.ts',
	'noindex-routes.test.ts',
	'og-image-url.test.ts',
	'playwright-selection.test.ts',
	'prerender-sync.test.ts',
	'pwa-manifest.test.ts',
	'security-headers-sync.contract.test.ts',
	'source-tree.ts',
	'strip-varlock-secrets.ts',
	'strip-varlock-secrets.test.ts',
	'svelte-kit-sync-lock.ts',
	'svelte-kit-sync-lock.test.ts',
	'sync-locales.ts',
	'test-backend-url.ts',
	'tsconfig.json',
	'ui-properties.ts',
	'ui-properties.test.ts',
	'validate-node-runtime.ts',
	'validate-node-runtime.test.ts',
	'varlock-cloudflare-env.test.ts',
	'version-config.test.ts',
	'validate-convex-env.ts',
	'validate-convex-env.test.ts',
	'vitest-sequencer.ts',
	'vitest-sequencer.test.ts'
];

export const BASE_RULES: ReadonlyArray<MoveRule<StarterWorkspace>> = [
	...stay('root', [
		'.agents/',
		'.claude/',
		'.codex/',
		'.github/',
		'.husky/',
		'.macroscope/',
		'.vscode/',
		'docker/',
		'docs/',
		'eslint/',
		'infra/',
		'patches/',
		'.gitattributes',
		'.gitignore',
		'.mcp.json',
		'.npmrc',
		'.oxlintrc.json',
		'.prettierignore',
		'.prettierrc',
		'.saas-starter-scaffold.json',
		'.tolgeerc',
		'.upstream-sync.json',
		'.upstream-sync.layout.ts',
		'AGENTS.md',
		'LICENSE',
		'README.md',
		'btca.config.jsonc',
		'bun.lock',
		'bunfig.toml',
		'eslint.config.js',
		'knowledge-policy.config.test.ts',
		'knowledge-policy.config.ts',
		'package.json',
		'renovate.json',
		'skills-lock.json',
		'tsconfig.tooling.json',
		'vitest.tooling.config.ts',
		'scripts/__fixtures__/static-checks/',
		'scripts/__fixtures__/template-setup/',
		'scripts/english-policy/',
		'scripts/knowledge-policy/',
		'scripts/static-checks/'
	]),
	...files('root', 'scripts/', 'scripts/', ROOT_SCRIPTS),

	directory('web', 'src/', 'apps/web/src/'),
	directory('web', 'static/', 'apps/web/static/'),
	directory('web', 'e2e/', 'apps/web/e2e/'),
	directory('web', 'third-party-notices/', 'apps/web/third-party-notices/'),
	directory('web', 'scripts/deploy/', 'apps/web/scripts/deploy/'),
	directory('web', 'scripts/desk-computer/', 'apps/web/scripts/desk-computer/'),
	directory('web', 'scripts/model-eval/', 'apps/web/scripts/model-eval/'),
	directory('web', 'scripts/process/', 'apps/web/scripts/process/'),
	directory('web', 'scripts/release/', 'apps/web/scripts/release/'),
	directory('web', 'scripts/third-party-licenses/', 'apps/web/scripts/third-party-licenses/'),
	...files('web', '', 'apps/web/', [
		'.env.schema',
		'_headers',
		'bundle-budget.json',
		'jsrepo.json',
		'knip.config.ts',
		'lighthouse-budget.json',
		'playwright.config.ts',
		'third-party-licenses.config.json',
		'tsconfig.json',
		'vercel.json',
		'vite.config.ts',
		'wrangler.toml'
	]),
	...files('web', 'scripts/', 'apps/web/scripts/', WEB_SCRIPTS),

	directory('backend', 'src/lib/confect/', 'packages/backend/confect/'),
	{ from: 'src/lib/confect/convex-env.d.ts', to: null, owner: 'backend' },
	directory('backend', 'src/lib/convex/', 'packages/backend/convex/'),
	directory('backend', 'src/lib/convex-components/', 'packages/backend/convex-components/'),
	directory(
		'backend',
		'scripts/__fixtures__/convex-surface/',
		'packages/backend/scripts/__fixtures__/convex-surface/'
	),
	directory(
		'backend',
		'scripts/__fixtures__/convex-surface-any/',
		'packages/backend/scripts/__fixtures__/convex-surface-any/'
	),
	directory(
		'backend',
		'scripts/__fixtures__/convex-surface-broken/',
		'packages/backend/scripts/__fixtures__/convex-surface-broken/'
	),
	{ from: '.env.convex.example', to: null, owner: 'backend' },
	{ from: '.cursor/', to: null, owner: 'root' },
	{ from: 'opencode.jsonc', to: null, owner: 'root' },
	...files('backend', '', 'packages/backend/', [
		'.env-convex.schema',
		'autumn.config.ts',
		'convex.json'
	]),
	...files('backend', 'src/lib/', 'packages/backend/shared/', BACKEND_SHARED),
	...files('backend', 'scripts/', 'packages/backend/scripts/', BACKEND_SCRIPTS),

	directory('ui', 'src/lib/components/ui/', 'packages/ui/src/components/ui/'),
	...files('ui', 'src/lib/', 'packages/ui/src/', [
		'utils.ts',
		'utils.test.ts',
		'utils/math.ts',
		'utils/math.test.ts',
		'theme.svelte.ts',
		'theme.svelte.test.ts',
		'hooks/use-haptic.svelte.ts',
		'hooks/use-haptic.svelte.test.ts',
		'hooks/use-clipboard.svelte.ts',
		'hooks/use-clipboard.svelte.test.ts',
		'hooks/is-mobile.svelte.ts'
	]),
	...files('ui', '', 'packages/ui/', ['components.json']),

	directory('emails', 'src/lib/emails/', 'packages/emails/src/'),
	...files('emails', 'scripts/', 'packages/emails/scripts/', [
		'build-emails.ts',
		'build-emails.test.ts'
	]),

	directory('product-config', 'src/i18n/', 'packages/product-config/src/i18n/'),
	...files('product-config', 'src/lib/', 'packages/product-config/src/', [
		'config/site.ts',
		'config/legal.ts',
		'config/support.ts',
		'i18n/languages.ts',
		'i18n/static-translations.generated.ts'
	]),
	file(
		'product-config',
		'scripts/sync-locale-catalogs.ts',
		'packages/product-config/scripts/sync-locales.ts'
	),

	...files('tooling', 'scripts/', 'packages/tooling/src/', TOOLING_SCRIPTS),
	file(
		'tooling',
		'src/test/jsdom-animation-frame.ts',
		'packages/tooling/test-setup/jsdom-animation-frame.ts'
	),
	file(
		'tooling',
		'src/test/jsdom-animation-frame.test.ts',
		'packages/tooling/test-setup/jsdom-animation-frame.test.ts'
	),
	file(
		'tooling',
		'scripts/__fixtures__/static-checks/private-checkout.ts',
		'packages/tooling/src/private-checkout.ts'
	),

	...stay('eslint-plugin', ['packages/eslint-plugin/']),
	...stay('create-saas-starter', ['packages/create-saas-starter/']),
	{ from: 'packages/create-saas-starter/bun.lock', to: null, owner: 'create-saas-starter' },

	{ from: 'scripts/layout/', to: null, owner: 'root' },
	{
		from: 'scripts/layout/tree/check-workspace-graph.ts',
		to: 'scripts/check-workspace-graph.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/check-workspace-graph.test.ts',
		to: 'scripts/check-workspace-graph.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/command-surface.ts',
		to: 'scripts/command-surface.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/command-surface.test.ts',
		to: 'scripts/command-surface.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/workspace-exports.ts',
		to: 'scripts/workspace-exports.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/workspace-exports.test.ts',
		to: 'scripts/workspace-exports.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/knip-surface.ts',
		to: 'scripts/knip-surface.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/knip-surface.test.ts',
		to: 'scripts/knip-surface.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/inventory-parsers.ts',
		to: 'packages/backend/scripts/inventory-parsers.ts',
		owner: 'backend'
	},
	{
		from: 'scripts/layout/tree/inventory-parsers.test.ts',
		to: 'packages/backend/scripts/inventory-parsers.test.ts',
		owner: 'backend'
	},
	{
		from: 'scripts/layout/tree/inventory-violations.ts',
		to: 'scripts/inventory-violations.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/inventory-violations.test.ts',
		to: 'scripts/inventory-violations.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/flat-specifiers.ts',
		to: 'scripts/flat-specifiers.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/flat-specifiers.test.ts',
		to: 'scripts/flat-specifiers.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/workspace-versions.ts',
		to: 'scripts/workspace-versions.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/workspace-versions.test.ts',
		to: 'scripts/workspace-versions.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/workflow-commands.ts',
		to: 'scripts/workflow-commands.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/workflow-commands.test.ts',
		to: 'scripts/workflow-commands.test.ts',
		owner: 'root'
	},
	{
		from: 'scripts/layout/tree/catalog-manifest.ts',
		to: 'packages/tooling/src/catalog-manifest.ts',
		owner: 'tooling'
	},
	{
		from: 'scripts/layout/tree/catalog-manifest.test.ts',
		to: 'packages/tooling/src/catalog-manifest.test.ts',
		owner: 'tooling'
	},
	{
		from: 'scripts/__fixtures__/static-checks/workspace-layout.ts',
		to: 'scripts/workspace-check-layout.ts',
		owner: 'root'
	},
	{ from: 'scripts/__fixtures__/static-checks/moved-differences.ts', to: null, owner: 'root' },
	{
		from: '.agents/skills/upstream-sync/scripts/workspace-boundary.test.ts',
		to: null,
		owner: 'root'
	},
	{
		from: '.agents/skills/upstream-sync/scripts/layout-consumers.test.ts',
		to: null,
		owner: 'root'
	}
];

export const PRODUCED_FILES: ReadonlyArray<{ producer: string; outputs: readonly string[] }> = [
	{ producer: 'scripts/build-emails.ts', outputs: ['src/lib/emails/generated/index.ts'] }
];

export const FLAT_PATHS_WRITTEN_ANEW: readonly string[] = [
	'knip.config.ts',
	'tsconfig.json',
	'scripts/tsconfig.json'
];

export interface Placement<O extends Owner = Owner> {
	readonly to: string | null;
	readonly owner: O;
	readonly rule: MoveRule<O>;
	/** The subject whose file rule the path follows, when it is a test placed beside its subject. */
	readonly subject?: string;
}

export interface MoveTable<O extends Owner = Owner> {
	readonly rules: ReadonlyArray<MoveRule<O>>;
	readonly workspaces: readonly ProductWorkspace[];
	/** Where `path` lands and who owns it, or `undefined` when no rule covers it. */
	place(path: string): Placement<O> | undefined;
	/** The subjects of a test that land apart, which leave the test without a placement. */
	apart(path: string): readonly string[];
}

const TEST_FILE = /^(.+)\.(?:test|spec)(\.[^./]+)$/;

/**
 * The paths a test or spec file names as its subject: `X.test.E` and `X.spec.E` name `X.E`,
 * `X.svelte.test.E` also names `X.svelte`, and `X.<q>.test.E` also names `X.E`.
 */
export function testSubjects(path: string): string[] {
	const match = TEST_FILE.exec(path);
	if (!match) return [];
	const [, stem = '', extension = ''] = match;
	const slash = stem.lastIndexOf('/') + 1;
	const name = stem.slice(slash);
	if (name === '') return [];
	if (stem.endsWith('.svelte')) return [stem + extension, stem];
	const qualified = qualifiedSubject(path);
	return qualified ? [stem + extension, qualified] : [stem + extension];
}

/** The subject `X.E` that a qualified test `X.<q>.test.E` names, or `undefined` for another form. */
export function qualifiedSubject(path: string): string | undefined {
	const match = TEST_FILE.exec(path);
	if (!match) return undefined;
	const [, stem = '', extension = ''] = match;
	const slash = stem.lastIndexOf('/') + 1;
	const dot = stem.lastIndexOf('.');
	if (dot <= slash || stem.endsWith('.svelte')) return undefined;
	return stem.slice(0, dot) + extension;
}

export interface TableInputs {
	/** The tracked flat paths of the checkout; without them a test never follows its subject. */
	readonly tracked?: Iterable<string>;
	readonly workspaces?: readonly ProductWorkspace[];
}

/**
 * The move table of `rules`. Built with the checkout's tracked paths, it places a test that no
 * rule names exactly beside a tracked subject that a file rule moves.
 */
export function createMoveTable<O extends Owner>(
	rules: ReadonlyArray<MoveRule<O>>,
	{ tracked, workspaces = [] }: TableInputs = {}
): MoveTable<O> {
	const byFrom = new Map<string, MoveRule<O>>();
	for (const rule of rules) {
		const problem =
			ruleProblem(rule, workspaces) ??
			(byFrom.has(rule.from) ? `Two rules move ${rule.from}` : undefined);
		if (problem) throw new Error(problem);
		byFrom.set(rule.from, rule);
	}
	const paths: ReadonlySet<string> = new Set(tracked);
	const following = tracked !== undefined;
	const byRule = (path: string): Placement<O> | undefined => {
		const exact = byFrom.get(path);
		if (exact) return { to: exact.to, owner: exact.owner, rule: exact };
		for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
			const rule = byFrom.get(path.slice(0, end + 1));
			if (rule) return { to: rule.to && rule.to + path.slice(end + 1), owner: rule.owner, rule };
		}
		return undefined;
	};
	const subjectHomes = (path: string) =>
		testSubjects(path).flatMap((subject) => {
			if (!paths.has(subject)) return [];
			const placement = byRule(subject);
			if (!placement?.to) return [];
			const ruled = placement.rule.from === subject;
			const to = posix.join(posix.dirname(placement.to), posix.basename(path));
			return [{ subject, ruled, to, owner: placement.owner, rule: placement.rule }];
		});
	const apart = (path: string): string[] => {
		if (!following || byFrom.has(path)) return [];
		const homes = subjectHomes(path);
		if (!homes.some(({ ruled }) => ruled)) return [];
		const places = new Set(homes.map(({ to, owner }) => `${owner}\t${posix.dirname(to)}`));
		return places.size > 1 ? homes.map(({ subject }) => subject) : [];
	};
	const place = (path: string): Placement<O> | undefined => {
		if (!following || byFrom.has(path)) return byRule(path);
		const homes = subjectHomes(path);
		const followed = homes.find(({ ruled }) => ruled);
		if (!followed) return byRule(path);
		if (apart(path).length) return undefined;
		return {
			to: followed.to,
			owner: followed.owner,
			rule: followed.rule,
			subject: followed.subject
		};
	};
	return { rules, workspaces, place, apart };
}

export type EdgePair = readonly [from: string, to: string];

export type ContentInput = readonly [workspace: string, directory: `${string}/`];

/** The default export of a product's `.upstream-sync.layout.ts`. */
export interface LayoutExtension {
	readonly rules: readonly MoveRule[];
	readonly knownEdges?: readonly EdgePair[];
	readonly contentInputs?: readonly ContentInput[];
	readonly workspaces?: readonly ProductWorkspace[];
}

/**
 * The starter's placement by its rules alone. It reads no checkout, so a test never follows its
 * subject here; on the starter's own tracked paths both placements agree.
 */
export const BASE_TABLE = createMoveTable(BASE_RULES);

export type Layout = 'flat' | 'workspace';

/** A revision is a workspace revision when it holds `apps/web/package.json`. */
export function layoutOf(revision: string, cwd: string = process.cwd()): Layout {
	const git = (args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf-8' });
	const commit = git(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
	if (commit.status !== 0) throw new Error(`${revision} is not a commit in ${cwd}`);
	const listed = git([
		'ls-tree',
		'--name-only',
		commit.stdout.trim(),
		'--',
		'apps/web/package.json'
	]);
	if (listed.status !== 0) throw new Error(`git ls-tree failed: ${listed.stderr}`);
	return listed.stdout.trim() === 'apps/web/package.json' ? 'workspace' : 'flat';
}
