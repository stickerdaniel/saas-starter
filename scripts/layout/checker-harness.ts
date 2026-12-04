import type { Edit } from './replacements.ts';

export const CHECKER_HARNESS_EDITS: readonly Edit[] = [
	[
		"\t'knowledge-policy.config.ts',\n\t'src/lib/content/legal-content-dates.ts',\n\t'src/lib/content/legal-metadata.ts',\n\t'src/lib/i18n/language-codes.generated.js',\n\t'tsconfig.json'\n];",
		"\t'packages/tooling/src',\n\t'scripts/convex-consumer-compat.ts',\n\t'knowledge-policy.config.ts',\n\t'apps/web/scripts/svelte-kit-sync-lock.ts',\n\t'apps/web/src/lib/content/legal-content-dates.ts',\n\t'apps/web/src/lib/content/legal-metadata.ts',\n\t'apps/web/src/lib/i18n/language-codes.generated.js',\n\t'tsconfig.json',\n\t'packages/tooling/tsconfig.base.json'\n];"
	],
	[
		"\t'src/lib/content/legal-content-dates.ts',\n\t'src/lib/content/legal-metadata.ts',\n\t'scripts/terminal-output.ts',\n\t'scripts/convex-consumer-compat.ts',\n\t'scripts/english-policy/content.ts',\n\t'packages/eslint-plugin/src/control-character-policy.js',\n\t'knowledge-policy.config.ts',\n\t'src/lib/i18n/language-codes.generated.js'\n];",
		"\t'apps/web/src/lib/content/legal-content-dates.ts',\n\t'apps/web/src/lib/content/legal-metadata.ts',\n\t'scripts/terminal-output.ts',\n\t'scripts/convex-consumer-compat.ts',\n\t'scripts/english-policy/content.ts',\n\t'packages/eslint-plugin/src/control-character-policy.js',\n\t'packages/tooling/src/git-context.ts',\n\t'knowledge-policy.config.ts',\n\t'apps/web/src/lib/i18n/language-codes.generated.js'\n];"
	],
	[
		"\t'.agents/skills/tsconfig.json',\n\t'src/lib/convex/tsconfig.json',\n\t'src/app.html',\n\t'src/lib/billing/checkout-result.ts',\n\t'src/lib/confect/constants.ts',\n\t'static/favicon.ico'\n];",
		"\t'apps/web/package.json',\n\t'packages/backend/package.json',\n\t'packages/ui/package.json',\n\t'packages/emails/package.json',\n\t'packages/product-config/package.json',\n\t'packages/tooling/package.json',\n\t'packages/eslint-plugin/package.json',\n\t'.agents/skills/tsconfig.json',\n\t'apps/web/tsconfig.json',\n\t'packages/backend/convex/tsconfig.json',\n\t'apps/web/src/app.html',\n\t'apps/web/src/lib/billing/checkout-result.ts',\n\t'packages/backend/confect/constants.ts',\n\t'apps/web/static/favicon.ico'\n];"
	],
	[
		"\targs: ['run', '--cwd', 'packages/create-saas-starter', 'knip', '--no-progress'],\n\tcwd: ''\n};\nexport const CLI_TYPES: CommandInvocation = { command: 'bun', args: ['run', 'check:cli'] };",
		"\targs: ['run', 'knip', '--no-progress'],\n\tcwd: 'packages/create-saas-starter'\n};\nexport const CLI_TYPES: CommandInvocation = { command: 'bun', args: ['run', 'typecheck'] };"
	],
	[
		"\tconst modules = path.join(ROOT, 'node_modules');\n\tconst app = path.join(modules, '$app');",
		"\tconst modules = path.join(ROOT, 'apps/web', 'node_modules');\n\tconst app = path.join(modules, '$app');"
	],
	[
		"\t\tlinkDependencies(realpathSync.native(ROOT), checkerTemplateRepository);\n\t\tconst templateAppBeforeSeed = existsSync(\n\t\t\tpath.join(checkerTemplateRepository, 'node_modules', '$app')\n\t\t);",
		"\t\tlinkDependencies(realpathSync.native(ROOT), checkerTemplateRepository);\n\t\tconst templateApp = path.join(checkerTemplateRepository, 'apps/web');\n\t\tconst templateAppBeforeSeed = existsSync(path.join(templateApp, 'node_modules', '$app'));"
	],
	[
		'\t\t\tseedGeneratedKitProject(checkerTemplateRepository);',
		'\t\t\tseedGeneratedKitProject(templateApp);'
	],
	[
		"for (const modules of ['node_modules'])",
		"for (const modules of ['node_modules', 'apps/web/node_modules'])"
	]
];

export const CREATOR_GUARD_TEST_EDITS: readonly Edit[] = [
	[
		'\t\tconst checkout = createCheckerClone();\n\t\tcheckout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...CLI_KNIP, status: 24 });\n',
		"\t\tconst checkout = createCheckerClone();\n\t\tcheckout.env.GITHUB_ACTIONS = 'false';\n\t\tcheckout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...CLI_KNIP, status: 24 });\n"
	],
	[
		"\t\t\t\tknipRunsIn(['', 'packages/create-saas-starter'])\n",
		"\t\t\t\tknipRunsIn([\n\t\t\t\t\t'apps/web',\n\t\t\t\t\t'packages/backend',\n\t\t\t\t\t'packages/create-saas-starter',\n\t\t\t\t\t'packages/emails',\n\t\t\t\t\t'packages/eslint-plugin',\n\t\t\t\t\t'packages/product-config',\n\t\t\t\t\t'packages/tooling',\n\t\t\t\t\t'packages/ui'\n\t\t\t\t])\n"
	],
	{ all: 'FLAT_CHECK_LAYOUT', to: 'WORKSPACE_CHECK_LAYOUT' },
	[
		'\t\t\t\t"import { creatorPackageState, WORKSPACE_CHECK_LAYOUT } from \'./scripts/static-checks\';",\n',
		'\t\t\t\t"import { creatorPackageState } from \'./scripts/static-checks\';",\n\t\t\t\t"import { WORKSPACE_CHECK_LAYOUT } from \'./scripts/workspace-check-layout\';",\n'
	],
	[
		"it('accepts the creator scripts where the flat layout keeps them'",
		"it('accepts the creator scripts where the workspace layout keeps them'"
	],
	[
		"const STANDALONE = 'type-coverage-probe.ts';\n\tconst COVERED = 'src/lib/billing/checkout-result.ts';",
		"const STANDALONE = 'apps/web/type-coverage-probe.ts';\n\tconst COVERED = 'apps/web/src/lib/billing/checkout-result.ts';"
	],
	[
		"const module = 'src/lib/type-coverage-probe.mts';",
		"const module = 'apps/web/src/lib/type-coverage-probe.mts';"
	],
	[
		"path.join(checkout.repository, 'type-coverage-relay.ts'),",
		"path.join(checkout.repository, 'apps/web/type-coverage-relay.ts'),"
	],
	[
		"path.join(checkout.repository, 'src/lib/type-coverage-importer.ts'),",
		"path.join(checkout.repository, 'apps/web/src/lib/type-coverage-importer.ts'),"
	],
	[
		"const link = 'src/lib/type-coverage-link.ts';",
		"const link = 'apps/web/src/lib/type-coverage-link.ts';"
	],
	[
		"\t\t\t\t'Command failed: bun run --cwd packages/create-saas-starter knip --no-progress'",
		"\t\t\t\t'Command failed: bun run knip --no-progress'"
	]
];
