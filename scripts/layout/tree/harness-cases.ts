import type { PathLiteralEdits } from '../path-literals.ts';
import type { Edit } from '../replacements.ts';

const TREE_WINDOWS_DEPENDENCIES = `const WINDOWS_LIFECYCLE_DEPENDENCIES = [
	'package.json',
	'bun.lock',
	'packages/create-saas-starter/package.json',
	'packages/create-saas-starter/src/process.ts',
	'packages/create-saas-starter/test/lifecycle.test.ts',
	'apps/web/tsconfig.json',
	'tsconfig.tooling.json',
	'vitest.tooling.config.ts',
	'packages/tooling/src/vitest-settings.ts',
	'scripts/template-setup.ts',
	'scripts/template-setup.integration.test.ts',
	'scripts/__fixtures__/template-setup/package.json',
	'scripts/__fixtures__/template-setup/src/lib/content/legal-content-dates.ts',
	'apps/web/src/lib/content/legal-content-dates.ts',
	'apps/web/src/lib/content/legal-metadata.ts',
	'packages/product-config/src/config/legal.ts',
	'packages/product-config/src/config/site.ts',
	'README.md',
	'apps/web/wrangler.toml',
	'packages/create-saas-starter/scripts/test-packed.ts',
	'knowledge-policy.config.ts',
	'.agents/skills/upstream-sync/layout/v3.ts',
	'packages/eslint-plugin/src/control-character-policy.js',
	'scripts/knowledge-policy/example.ts',
	'scripts/english-policy/example.ts',
	'apps/web/src/lib/i18n/language-codes.generated.js',
	'apps/web/scripts/dev-cloud.ts',
	'apps/web/scripts/dev-cloud.test.ts',
	'apps/web/scripts/dev-restart-files.ts',
	'scripts/dev-lockfile.test.ts',
	'packages/tooling/src/git-context.ts',
	'packages/tooling/src/git-context.test.ts',
	'packages/tooling/src/private-checkout.test.ts',
	'packages/tooling/src/private-checkout.ts',
	'scripts/static-checks.ts',
	'scripts/static-checks.test.ts',
	'scripts/static-checks.processes.test.ts',
	'scripts/static-checks.knip.test.ts',
	'scripts/static-checks.knip-cli.test.ts',
	'scripts/static-checks.knip-types.test.ts',
	'apps/web/scripts/svelte-kit-sync-lock.ts',
	'apps/web/scripts/svelte-kit-sync-lock.test.ts',
	'packages/backend/scripts/checkout-lock.ts',
	'packages/backend/scripts/checkout-lock.test.ts',
	'packages/backend/scripts/confect-codegen.ts',
	'packages/backend/scripts/confect-codegen.closure.test.ts',
	'packages/backend/scripts/confect-codegen.fixtures.ts',
	'scripts/terminal-output.ts',
	'packages/tooling/src/test-executable.ts',
	'scripts/__fixtures__/static-checks/command-recorder.ts',
	'scripts/__fixtures__/static-checks/knip-harness.ts',
	'packages/tooling/src/windows-job.ts',
	'packages/tooling/src/windows-job-runner.ps1'
];
`;

const ROOT_KNIP = "{ command: 'bun', args: ['run', 'knip', '--no-progress'], cwd: '' }";
const TOOLING_KNIP =
	"{ command: 'bun', args: ['run', 'knip', '--no-progress'], cwd: 'packages/tooling' }";

const KNIP_TEST_EDITS: readonly Edit[] = [
	['\tknipInvocations,\n\tknipSuite,', '\tknipDirectories,\n\tknipInvocations,\n\tknipSuite,'],
	[
		"\targs: ['prettier', '--write', '--ignore-unknown', '--', 'README.md', 'scripts/test-executable.ts']\n",
		"\targs: [\n\t\t'prettier',\n\t\t'--write',\n\t\t'--ignore-unknown',\n\t\t'--',\n\t\t'README.md',\n\t\t'packages/tooling/src/test-executable.ts'\n\t]\n"
	],
	[
		"\targs: ['eslint', '--fix', 'scripts/test-executable.ts']",
		"\targs: ['eslint', '--fix', 'packages/tooling/src/test-executable.ts']"
	],
	{
		from: 'const WINDOWS_LIFECYCLE_DEPENDENCIES = [',
		until: '// A tracked TypeScript file',
		to: TREE_WINDOWS_DEPENDENCIES
	},
	[
		"const LINTED_SOURCE = 'scripts/test-executable.ts';",
		"const LINTED_SOURCE = 'packages/tooling/src/test-executable.ts';\nconst EVERY_KNIP_PROJECT = [\n\t'',\n\t'apps/web',\n\t'packages/backend',\n\t'packages/create-saas-starter',\n\t'packages/emails',\n\t'packages/eslint-plugin',\n\t'packages/product-config',\n\t'packages/tooling',\n\t'packages/ui'\n];"
	],
	[
		"appendFileSync(logPath, JSON.stringify({ command: 'compat', args: process.argv.slice(2) }) + '\\\\n');",
		"appendFileSync(logPath, JSON.stringify({ command: 'compat', args: process.argv.slice(2), cwd: process.cwd() }) + '\\\\n');"
	],
	[
		"\t\tconst app = path.join(checkerTemplateRepository, 'node_modules', '$app');",
		"\t\tconst app = path.join(checkerTemplateRepository, 'apps/web', 'node_modules', '$app');"
	],
	[
		"\t\t\tpath.join(realpathSync(checkerTemplateRepository), 'node_modules', '$app', 'tsconfig.json')\n",
		"\t\t\tpath.join(\n\t\t\t\trealpathSync(checkerTemplateRepository),\n\t\t\t\t'apps/web',\n\t\t\t\t'node_modules',\n\t\t\t\t'$app',\n\t\t\t\t'tsconfig.json'\n\t\t\t)\n"
	],
	[
		"\t\tconst childCommands = [\n\t\t\t'bun install --cwd packages/create-saas-starter --frozen-lockfile --ignore-scripts',\n\t\t\t'bun run --cwd packages/create-saas-starter vitest --run test/process.test.ts test/lifecycle.test.ts'\n\t\t];\n",
		"\t\texpect(steps.filter((entry) => entry.includes('run: bun install '))).toHaveLength(1);\n\t\tconst childCommands = [\n\t\t\t'bun run --cwd packages/create-saas-starter test:files test/process.test.ts test/lifecycle.test.ts'\n\t\t];\n"
	],
	[
		"\t\t\t'bun vitest --config vitest.tooling.config.ts --run scripts/static-checks.knip.test.ts scripts/static-checks.knip-cli.test.ts scripts/static-checks.knip-types.test.ts'\n",
		"\t\t\t'bun run test:root scripts/static-checks.knip.test.ts scripts/static-checks.knip-cli.test.ts scripts/static-checks.knip-types.test.ts'\n"
	],
	[
		"\t\tconst commands = readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8').match(\n\t\t\t/^ +run: (?:bunx|bun(?: run)?) vitest\\b.*$/gm\n\t\t);\n\t\texpect(commands?.length).toBeGreaterThan(0);\n\t\tfor (const command of commands!) expect(command).toContain('--config vitest.tooling.config.ts');\n",
		"\t\tconst workflow = readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8');\n\t\tconst { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {\n\t\t\tscripts: Record<string, string>;\n\t\t};\n\t\texpect(workflow.match(/^ +run: bun run test:root .*$/gm)?.length).toBeGreaterThan(0);\n\t\texpect(workflow).not.toMatch(/^ +run: (?:bunx|bun(?: run)?) vitest\\b/m);\n\t\texpect(scripts['test:root']).toContain('--config vitest.tooling.config.ts');\n"
	],
	[
		"\t\texpect(workflow).toContain(\n\t\t\t'run: bun install --cwd packages/create-saas-starter --frozen-lockfile --ignore-scripts'\n\t\t);\n\t\texpect(workflow).toContain(\n\t\t\t'run: bun run --cwd packages/create-saas-starter vitest --run test/process.test.ts test/lifecycle.test.ts'\n\t\t);\n",
		"\t\texpect(workflow.match(/run: bun install .*/g)).toEqual([\n\t\t\t'run: bun install --frozen-lockfile --ignore-scripts'\n\t\t]);\n\t\texpect(workflow).toContain(\n\t\t\t'run: bun run --cwd packages/create-saas-starter test:files test/process.test.ts test/lifecycle.test.ts'\n\t\t);\n"
	],
	[
		"\t\t\t\t\t\t\tprevious_filename: 'scripts/dev-cloud.ts'",
		"\t\t\t\t\t\t\tprevious_filename: 'apps/web/scripts/dev-cloud.ts'"
	],
	[
		"\t\t\t\t[[{ filename: 'docs/example.md' }], [{ filename: 'scripts/dev-cloud.test.ts' }]],\n",
		"\t\t\t\t[[{ filename: 'docs/example.md' }], [{ filename: 'apps/web/scripts/dev-cloud.test.ts' }]],\n"
	],
	[
		"\t\t['the full CI gate', ['--ci'], undefined],\n\t\t['the full-project lint scope', ['--ci', '--scope', 'lint'], undefined],\n\t\t['a named lint file', ['--ci', '--scope', 'lint', 'README.md'], undefined],\n\t\t[\n\t\t\t'a nonempty files-from stream',\n\t\t\t['--ci', '--scope', 'lint', '--files-from', '-'],\n\t\t\t'README.md\\0'\n\t\t]\n\t] as const)(\n\t\t'runs both Knip configs once in %s',\n\t\t(_label, args, input) => {",
		"\t\t['the full CI gate', ['--ci'], undefined, EVERY_KNIP_PROJECT],\n\t\t['the full-project lint scope', ['--ci', '--scope', 'lint'], undefined, EVERY_KNIP_PROJECT],\n\t\t['a named lint file', ['--ci', '--scope', 'lint', 'README.md'], undefined, ['']],\n\t\t[\n\t\t\t'a nonempty files-from stream',\n\t\t\t['--ci', '--scope', 'lint', '--files-from', '-'],\n\t\t\t'README.md\\0',\n\t\t\t['']\n\t\t]\n\t] as const)(\n\t\t'runs each selected Knip project once in %s',\n\t\t(_label, args, input, directories) => {"
	],
	[
		'\t\t\t\texpect(knipInvocations(checkout)).toEqual([KNIP]);\n\t\t\t\texpect(cliKnipInvocations(checkout)).toEqual([CLI_KNIP]);\n',
		'\t\t\t\texpect(knipInvocations(checkout)).toEqual([KNIP]);\n\t\t\t\texpect(knipDirectories(checkout).toSorted()).toEqual(directories);\n'
	],
	[
		'\t\t\tconst log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);\n\n\t\t\texpect(result.status, output).toBe(0);\n\t\t\texpect(knipInvocations(checkout)).toEqual([KNIP]);\n\t\t\texpect(cliKnipInvocations(checkout)).toEqual([CLI_KNIP]);\n\t\t\t// The second name',
		"\t\t\tconst log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);\n\t\t\tconst runs = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);\n\n\t\t\texpect(result.status, output).toBe(0);\n\t\t\texpect(knipInvocations(checkout)).toEqual([KNIP]);\n\t\t\texpect(knipDirectories(checkout).toSorted()).toEqual(['', 'packages/tooling']);\n\t\t\t// The second name"
	],
	[
		'\t\t\texpect(indexOfInvocation(log, KNIP)).toBeGreaterThan(indexOfInvocation(log, PRETTIER_WRITE));\n\t\t\texpect(indexOfInvocation(log, KNIP)).toBeGreaterThan(indexOfInvocation(log, ESLINT_FIX));\n',
		`\t\t\tfor (const knip of [\n\t\t\t\t${ROOT_KNIP},\n\t\t\t\t${TOOLING_KNIP}\n\t\t\t]) {\n\t\t\t\texpect(indexOfInvocation(runs, knip)).toBeGreaterThan(\n\t\t\t\t\tindexOfInvocation(runs, PRETTIER_WRITE)\n\t\t\t\t);\n\t\t\t\texpect(indexOfInvocation(runs, knip)).toBeGreaterThan(indexOfInvocation(runs, ESLINT_FIX));\n\t\t\t}\n`
	],
	[
		'\t\tcheckout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...CLI_TYPES, status: 25 });\n',
		"\t\tcheckout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({\n\t\t\t...CLI_TYPES,\n\t\t\tcwd: 'packages/create-saas-starter',\n\t\t\tstatus: 25\n\t\t});\n"
	],
	[
		"\t\t\texpect(output).toContain('Command failed: bun run check:cli');\n",
		"\t\t\texpect(\n\t\t\t\treadCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)\n\t\t\t).toContainEqual({\n\t\t\t\tcommand: 'bun',\n\t\t\t\targs: ['run', 'typecheck'],\n\t\t\t\tcwd: 'packages/create-saas-starter'\n\t\t\t});\n\t\t\texpect(output).toContain('Command failed: bun run typecheck');\n"
	],
	[
		"\t\t\texpect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([\n\t\t\t\t{ command: 'compat', args: [] }\n\t\t\t]);\n",
		"\t\t\texpect(readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)).toEqual(\n\t\t\t\t[{ command: 'compat', args: [], cwd: '' }]\n\t\t\t);\n"
	],
	[
		"\t\t['deleting an imported module', 'src/lib/billing/checkout-result.ts', undefined, APP_TYPES],\n\t\t[\n\t\t\t'renaming a module to a non-source name',\n\t\t\t'src/lib/billing/checkout-result.ts',\n\t\t\t'docs/checkout-result.txt',\n\t\t\tAPP_TYPES\n\t\t],\n\t\t['deleting a Convex module', 'src/lib/confect/constants.ts', undefined, CONVEX_TYPES]\n",
		"\t\t[\n\t\t\t'deleting an imported module',\n\t\t\t'apps/web/src/lib/billing/checkout-result.ts',\n\t\t\tundefined,\n\t\t\tAPP_TYPES,\n\t\t\t'apps/web'\n\t\t],\n\t\t[\n\t\t\t'renaming a module to a non-source name',\n\t\t\t'apps/web/src/lib/billing/checkout-result.ts',\n\t\t\t'docs/checkout-result.txt',\n\t\t\tAPP_TYPES,\n\t\t\t'apps/web'\n\t\t],\n\t\t[\n\t\t\t'deleting a Convex module',\n\t\t\t'packages/backend/confect/constants.ts',\n\t\t\tundefined,\n\t\t\tCONVEX_TYPES,\n\t\t\t'packages/backend'\n\t\t]\n"
	],
	[
		'\t\t(_label, source, destination, typecheck) => {\n\t\t\tconst checkout = createCheckerClone();\n\t\t\tcheckout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...typecheck, status: 1 });\n',
		'\t\t(_label, source, destination, typecheck, cwd) => {\n\t\t\tconst checkout = createCheckerClone();\n\t\t\tcheckout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({\n\t\t\t\t...typecheck,\n\t\t\t\tcwd,\n\t\t\t\tstatus: 1\n\t\t\t});\n'
	],
	[
		"\tit('runs every subprocess at the root of the flat tree when started from a subdirectory', () => {",
		"\tit('runs every subprocess in its owner directory when started from a subdirectory', () => {"
	],
	[
		"\t\t\texpect(runs.filter((run) => run.cwd !== '')).toEqual([]);\n\t\t\texpect(runs).toContainEqual({ ...CLI_KNIP, cwd: '' });\n",
		`\t\t\tconst elsewhere = runs.filter((run) => run.cwd !== '');\n\t\t\texpect(elsewhere).toHaveLength(5);\n\t\t\texpect(elsewhere).toEqual(\n\t\t\t\texpect.arrayContaining([\n\t\t\t\t\t{ command: 'bun', args: ['svelte-kit', 'sync'], cwd: 'apps/web' },\n\t\t\t\t\t${TOOLING_KNIP},\n\t\t\t\t\t{ command: 'bun', args: ['scripts/build-emails.ts'], cwd: 'packages/emails' },\n\t\t\t\t\t{ command: 'bun', args: ['run', 'check'], cwd: 'packages/tooling' },\n\t\t\t\t\t{ command: 'bun', args: ['scripts/check-autumn-config.ts'], cwd: 'apps/web' }\n\t\t\t\t])\n\t\t\t);\n`
	],
	[
		"\t\tmkdirSync(path.join(checkout.repository, 'packages', 'emails'));\n",
		"\t\tmkdirSync(path.join(checkout.repository, 'packages', 'emails'), { recursive: true });\n"
	]
];

const HEADERS =
	"\t\tconst headers = [\n\t\t\t'Code formatting',\n\t\t\t'ESLint',\n\t\t\t'oxlint',\n\t\t\t'web knip',\n\t\t\t'backend knip',\n\t\t\t'ui knip',\n\t\t\t'emails knip',\n\t\t\t'product-config knip',\n\t\t\t'tooling knip',\n\t\t\t'eslint-plugin knip',\n\t\t\t'create-saas-starter knip',\n\t\t\t'root knip'\n\t\t];";
const ABSENT_LEDGER =
	"\t\t\texpect(output).toContain(\n\t\t\t\t'create-saas-starter knip skipped — creator package removed by setup'\n\t\t\t);";

const KNIP_CLI_TEST_EDITS: readonly Edit[] = [
	['\tCLI_KNIP,\n\tCLI_TYPES,', '\tCLI_TYPES,'],
	[
		'\treadCommandLog,\n\trunChecker,',
		'\tknipDirectories,\n\treadCommandLog,\n\treadCommandRuns,\n\trunChecker,'
	],
	[
		'const PROJECT_LINTERS = [ESLINT_PROJECT, OXLINT, KNIP, CLI_KNIP];',
		"const PROJECT_LINTERS: CommandInvocation[] = [\n\tESLINT_PROJECT,\n\tOXLINT,\n\t...[\n\t\t'apps/web',\n\t\t'packages/backend',\n\t\t'packages/ui',\n\t\t'packages/emails',\n\t\t'packages/product-config',\n\t\t'packages/tooling',\n\t\t'packages/eslint-plugin',\n\t\t'packages/create-saas-starter',\n\t\t''\n\t].map((cwd) => ({ command: 'bun', args: ['run', 'knip', '--no-progress'], cwd }))\n];"
	],
	[
		"\t\t\tstageRemoval(checkout, 'static/favicon.ico');",
		"\t\t\tstageRemoval(checkout, 'apps/web/static/favicon.ico');"
	],
	[
		"\t\t\tconst source = 'src/lib/billing/checkout-result.ts';\n\t\t\tconst destination = 'docs/checkout-result.txt';",
		"\t\t\tconst source = 'apps/web/src/lib/billing/checkout-result.ts';\n\t\t\tconst destination = 'docs/checkout-result.txt';"
	],
	[
		"\t\t\tconst source = 'src/lib/billing/checkout-result.ts';\n\t\t\ttry {\n\t\t\t\tstageRemoval(checkout, source, 'src/lib/billing/Checkout-result.ts');",
		"\t\t\tconst source = 'apps/web/src/lib/billing/checkout-result.ts';\n\t\t\ttry {\n\t\t\t\tstageRemoval(checkout, source, 'apps/web/src/lib/billing/Checkout-result.ts');"
	],
	[
		'\t\t\t\texpect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toContainEqual(APP_TYPES);',
		"\t\t\t\texpect(\n\t\t\t\t\treadCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)\n\t\t\t\t).toContainEqual({ ...APP_TYPES, cwd: 'apps/web' });"
	],
	[
		'\t\t\tconst log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);\n\t\t\treturn {',
		'\t\t\tconst log = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);\n\t\t\treturn {'
	],
	[
		"\t\tconst headers = ['Code formatting', 'ESLint', 'oxlint', 'knip', 'create-saas-starter knip'];",
		HEADERS
	],
	[
		'\t\t\t\tconst log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);\n\n\t\t\t\texpect(result.status, output).toBe(0);\n\t\t\t\texpect(PROJECT_LINTERS',
		'\t\t\t\tconst log = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);\n\n\t\t\t\texpect(result.status, output).toBe(0);\n\t\t\t\texpect(PROJECT_LINTERS'
	],
	[
		'\t\t\t...KNIP,\n\t\t\tstatus: 23,',
		"\t\t\tcommand: 'bun',\n\t\t\targs: ['run', 'knip', '--no-progress'],\n\t\t\tcwd: 'apps/web',\n\t\t\tstatus: 23,"
	],
	[
		"\t\t\texpect(knipInvocations(checkout)).toEqual([KNIP]);\n\t\t\t// A GitHub Actions run starts creator knip early, so only its step stays unreached.\n\t\t\texpect(output).not.toContain('create-saas-starter knip');\n",
		"\t\t\texpect(knipDirectories(checkout).filter((cwd) => cwd === 'apps/web')).toHaveLength(1);\n\t\t\texpect(output).not.toContain('create-saas-starter knip');\n\t\t\texpect(output).not.toContain('root knip');\n"
	],
	[
		"\t\t\texpect(output).toContain('Command failed: bun knip --no-progress');",
		"\t\t\texpect(output).toContain('Command failed: bun run knip --no-progress');"
	],
	[
		"\t\t\texpect(output).toContain('cli knip         skipped — creator package removed by setup');",
		ABSENT_LEDGER
	]
];

const FORMAT_TEST_EDITS: readonly Edit[] = [
	[
		"\t\tconst route = 'src/routes/[[lang]]/(marketing)/+page.svelte';",
		"\t\tconst route = 'apps/web/src/routes/[[lang]]/(marketing)/+page.svelte';"
	],
	[
		"\t\texpect(pattern).toBe('src/routes/[[][[]lang@(])@(])/[(]marketing[)]/[+]page.svelte');",
		"\t\texpect(pattern).toBe('apps/web/src/routes/[[][[]lang@(])@(])/[(]marketing[)]/[+]page.svelte');"
	]
];

const FORMAT_PATHS_TEST_EDITS: readonly Edit[] = [
	[
		"formatCheck(path.join(ROOT, 'src/varlock-env.d.ts'));",
		"formatCheck(path.join(ROOT, 'apps/web/src/varlock-env.d.ts'));"
	],
	[
		'\t\tconst relative = `src/i18n/format-unroutable-${process.pid}.bin`;',
		'\t\tconst relative = `packages/product-config/src/i18n/format-unroutable-${process.pid}.bin`;'
	]
];

const FORMAT_SCOPE_TEST_EDITS: readonly Edit[] = [
	[
		"\t\t\tconst vitest = run(['vitest', 'list', '--filesOnly']);",
		"\t\t\tconst vitest = run(['vitest', 'list', '--config', 'vitest.tooling.config.ts', '--filesOnly']);"
	],
	[
		"\t\t\tconst file = path.join(checkout.repository, 'src', 'i18n', 'repro.bin');",
		"\t\t\tconst file = path.join(checkout.repository, 'packages/product-config/src/i18n/repro.bin');"
	],
	[
		"\t\t\tconst staged = spawnSync('git', ['add', '--', 'src/i18n/repro.bin'], {",
		"\t\t\tconst staged = spawnSync('git', ['add', '--', 'packages/product-config/src/i18n/repro.bin'], {"
	],
	[
		"writeFileSync(path.join(checkout.repository, '.prettierignore'), 'static/repro.json\\n');",
		"writeFileSync(\n\t\t\t\tpath.join(checkout.repository, '.prettierignore'),\n\t\t\t\t'apps/web/static/repro.json\\n'\n\t\t\t);"
	],
	[
		"\t\t\tconst repro = path.join(checkout.repository, 'static', 'repro.json');",
		"\t\t\tconst repro = path.join(checkout.repository, 'apps/web/static/repro.json');"
	],
	[
		"\t\t\texpect(git(['add', '--', 'static/repro.json']).status).toBe(0);",
		"\t\t\texpect(git(['add', '--', 'apps/web/static/repro.json']).status).toBe(0);"
	],
	[
		"\t\t\t[SCRIPT, '--ci', '--scope', 'types', 'src/i18n/en.json'],",
		"\t\t\t[SCRIPT, '--ci', '--scope', 'types', 'packages/product-config/src/i18n/en.json'],"
	]
];

const PROCESSES_TEST_EDITS: readonly Edit[] = [
	[
		'\t\tconst relative = `src/lib/content/.static-checks-untracked-${process.pid}.md`;',
		'\t\tconst relative = `apps/web/src/lib/content/.static-checks-untracked-${process.pid}.md`;'
	]
];

const TERMINAL_OUTPUT_TEST_EDITS: readonly Edit[] = [
	['\t\tconst relative = `src/lib/${name}`;', '\t\tconst relative = `apps/web/src/lib/${name}`;']
];

const COMPAT_CONTRACT_TEST_EDITS: readonly Edit[] = [
	[
		"\t\t\tconst result = spawnSync(BUN, ['vitest', 'list', '--filesOnly'], {\n\t\t\t\tcwd: checkout.repository,\n\t\t\t\tenv: sanitizedGitEnv(),\n\t\t\t\tencoding: 'utf8',\n\t\t\t\ttimeout: 50_000\n\t\t\t});",
		"\t\t\tconst result = spawnSync(\n\t\t\t\tBUN,\n\t\t\t\t['vitest', 'list', '--config', 'vitest.tooling.config.ts', '--filesOnly'],\n\t\t\t\t{\n\t\t\t\t\tcwd: checkout.repository,\n\t\t\t\t\tenv: sanitizedGitEnv(),\n\t\t\t\t\tencoding: 'utf8',\n\t\t\t\t\ttimeout: 50_000\n\t\t\t\t}\n\t\t\t);"
	]
];

export const HARNESS_CASES: Readonly<Record<string, PathLiteralEdits>> = {
	'scripts/static-checks.knip.test.ts': {
		sha256: '64ba7d606eded1317df5e8dc2e6551922f317f267c589702b67b64af24012f5c',
		edits: KNIP_TEST_EDITS
	},
	'scripts/static-checks.knip-cli.test.ts': {
		sha256: '81f42ac00727d527e235cc0fbf1e8125d447edb82b477591cc22b20a4e8b4588',
		edits: KNIP_CLI_TEST_EDITS
	},
	'scripts/static-checks.format.test.ts': {
		sha256: '74cc3583305c04d7a3efbe7b6de3285250a3526057289479c568753a699bc705',
		edits: FORMAT_TEST_EDITS
	},
	'scripts/static-checks.format-paths.test.ts': {
		sha256: 'a5c6c627d25f464083d6234d63bedc59cde5684ccf525f0be4e847be7d2d4468',
		edits: FORMAT_PATHS_TEST_EDITS
	},
	'scripts/static-checks.format-scope.test.ts': {
		sha256: 'dfdf9305abc9cf30676659b740da76fcc1c981cfc23c84d284a96425dc673457',
		edits: FORMAT_SCOPE_TEST_EDITS
	},
	'scripts/static-checks.processes.test.ts': {
		sha256: '12a257fb5a40ed502d5fd58eec1a215d47ef31b0caddbc65b55f66973711277f',
		edits: PROCESSES_TEST_EDITS
	},
	'scripts/terminal-output.test.ts': {
		sha256: '7135affbe5db2340348142e8427d8d08fa2e76fb6681fb18a0a71d4079907ef4',
		edits: TERMINAL_OUTPUT_TEST_EDITS
	},
	'scripts/static-checks.compat-contract.test.ts': {
		sha256: 'fc7548d6714dd81e20c308f658bc1ab7c3d8beea9d07b4f86187f8b5c87e3be1',
		edits: COMPAT_CONTRACT_TEST_EDITS
	}
};
