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
		"export const KNIP: CommandInvocation = { command: 'bun', args: ['knip', '--no-progress'] };\nexport const CLI_KNIP: CommandInvocation = {\n\tcommand: 'bun',\n\targs: ['run', '--cwd', 'packages/create-saas-starter', 'knip', '--no-progress']\n};\nexport const CLI_TYPES: CommandInvocation = { command: 'bun', args: ['run', 'check:cli'] };",
		"export const KNIP: CommandInvocation = { command: 'bun', args: ['knip', '--no-progress'] };\nconst CREATOR = 'packages/create-saas-starter';\nexport const CLI_KNIP: CommandInvocation = {\n\tcommand: 'bun',\n\targs: ['run', 'knip', '--no-progress'],\n\tcwd: CREATOR\n};\nexport const CLI_TYPES: CommandInvocation = { command: 'bun', args: ['run', 'typecheck'] };"
	],
	[
		'export interface CommandInvocation {\n\tcommand: string;\n\targs: string[];\n}',
		'export interface CommandInvocation {\n\tcommand: string;\n\targs: string[];\n\tcwd?: string;\n}'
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
		"\t\t\tsymlinkSync(\n\t\t\t\tpath.join(checkerTemplateRepository, 'node_modules'),\n\t\t\t\tpath.join(repository, 'node_modules'),\n\t\t\t\tprocess.platform === 'win32' ? 'junction' : 'dir'\n\t\t\t);",
		"\t\t\tfor (const modules of ['node_modules', 'apps/web/node_modules']) {\n\t\t\t\tsymlinkSync(\n\t\t\t\t\tpath.join(checkerTemplateRepository, modules),\n\t\t\t\t\tpath.join(repository, modules),\n\t\t\t\t\tprocess.platform === 'win32' ? 'junction' : 'dir'\n\t\t\t\t);\n\t\t\t}"
	],
	[
		"\t\t\t\tenv: recorderEnv(path.join(directory, 'commands.jsonl'))",
		"\t\t\t\tenv: recorderEnv(path.join(directory, 'commands.jsonl'), repository)"
	],
	[
		"\tfunction recorderEnv(logPath: string): NodeJS.ProcessEnv {\n\t\tconst env: NodeJS.ProcessEnv = {\n\t\t\t...sanitizedGitEnv(),\n\t\t\tNO_COLOR: '1',\n\t\t\tPATH: `${recorderDirectory}${path.delimiter}${process.env.PATH ?? ''}`,\n\t\t\tSTATIC_CHECKS_COMMAND_LOG: logPath\n\t\t};",
		"\tfunction recorderEnv(logPath: string, repository?: string): NodeJS.ProcessEnv {\n\t\tconst env: NodeJS.ProcessEnv = {\n\t\t\t...sanitizedGitEnv(),\n\t\t\tNO_COLOR: '1',\n\t\t\tPATH: `${recorderDirectory}${path.delimiter}${process.env.PATH ?? ''}`,\n\t\t\tSTATIC_CHECKS_COMMAND_LOG: logPath,\n\t\t\t...(repository === undefined ? {} : { STATIC_CHECKS_COMMAND_ROOT: repository })\n\t\t};"
	],
	[
		'/**\n * Counts Knip invocations in both common Bun forms.',
		'function commandRecords(checkout: CheckerClone): CommandRun[] {\n\treturn readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);\n}\n\n/**\n * Counts Knip invocations in both common Bun forms.'
	],
	[
		"export function knipInvocations(checkout: CheckerClone): CommandInvocation[] {\n\treturn readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)\n\t\t.filter((invocation) => invocation.command === 'bun')",
		"export function knipInvocations(checkout: CheckerClone): CommandInvocation[] {\n\treturn commandRecords(checkout)\n\t\t.filter((invocation) => invocation.command === 'bun' && invocation.cwd === '')\n\t\t.map(({ command, args }) => ({ command, args }))"
	],
	[
		'export function cliKnipInvocations(checkout: CheckerClone): CommandInvocation[] {\n\treturn readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!).filter(',
		'export function cliKnipInvocations(checkout: CheckerClone): CommandInvocation[] {\n\treturn commandRecords(checkout).filter('
	],
	[
		'export function cliKnipInvocations(checkout: CheckerClone): CommandInvocation[] {',
		"export function knipDirectories(checkout: CheckerClone): string[] {\n\treturn commandRecords(checkout)\n\t\t.filter(({ command }) => command === 'bun')\n\t\t.map(({ args, cwd }) => ({ args: args[0] === 'run' ? args.slice(1) : args, cwd }))\n\t\t.filter(({ args }) => args[0] === 'knip')\n\t\t.map(({ args, cwd }) =>\n\t\t\targs.join(' ') === 'knip --no-progress' ? cwd : `${cwd}: ${args.join(' ')}`\n\t\t);\n}\n\nexport function cliKnipInvocations(checkout: CheckerClone): CommandInvocation[] {"
	],
	[
		'\t\t(entry) =>\n\t\t\tentry.command === invocation.command &&\n',
		"\t\t(entry) =>\n\t\t\tentry.command === invocation.command &&\n\t\t\t(entry.cwd ?? '') === (invocation.cwd ?? '') &&\n"
	]
];

export const COMMAND_RECORDER_EDITS: readonly Edit[] = [
	[
		'interface CommandResponse {\n\tcommand: string;\n\targs: string[];',
		'interface CommandResponse {\n\tcommand: string;\n\targs: string[];\n\tcwd?: string;'
	],
	[
		'const response = responses.find(\n\t(candidate) =>\n\t\tcandidate.command === command &&',
		"const root = process.env.STATIC_CHECKS_COMMAND_ROOT;\nconst directory =\n\troot === undefined\n\t\t? undefined\n\t\t: path.relative(realpathSync.native(root), realpathSync.native('.')).split(path.sep).join('/');\nconst response = responses.find(\n\t(candidate) =>\n\t\tcandidate.command === command &&\n\t\t(candidate.cwd === undefined || candidate.cwd === directory) &&"
	],
	[
		"import { appendFileSync } from 'node:fs';",
		"import { appendFileSync, realpathSync } from 'node:fs';"
	]
];

export const CREATOR_GUARD_TEST_EDITS: readonly Edit[] = [
	[
		'\tCLI_TYPES,\n\tKNIP,\n\tcliKnipInvocations,\n\tknipInvocations,\n',
		'\tCLI_TYPES,\n\tcliKnipInvocations,\n\tknipDirectories,\n'
	],
	[
		'\t\t\texpect(knipInvocations(checkout)).toEqual([KNIP]);\n\t\t\texpect(cliKnipInvocations(checkout)).toEqual([CLI_KNIP]);',
		"\t\t\texpect(knipDirectories(checkout)).toEqual([\n\t\t\t\t'apps/web',\n\t\t\t\t'packages/backend',\n\t\t\t\t'packages/ui',\n\t\t\t\t'packages/emails',\n\t\t\t\t'packages/product-config',\n\t\t\t\t'packages/tooling',\n\t\t\t\t'packages/eslint-plugin',\n\t\t\t\t'packages/create-saas-starter'\n\t\t\t]);\n\t\t\texpect(cliKnipInvocations(checkout)).toEqual([CLI_KNIP]);"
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
