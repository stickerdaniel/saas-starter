import type { PathLiteralEdits } from '../path-literals.ts';
import type { Edit } from '../replacements.ts';

const CONVEX_USAGE_TEST_EDITS: readonly Edit[] = [
	[
		'\t\texpect(unusedFunctions(await specInventory(checkout), projectSources(checkout))).toEqual(known);',
		"\t\texpect(\n\t\t\tunusedFunctions(\n\t\t\t\tawait specInventory(path.join(checkout, 'packages/backend')),\n\t\t\t\tprojectSources(checkout)\n\t\t\t)\n\t\t).toEqual(known);"
	]
];

const UNUSED_FUNCTIONS_EDITS: readonly Edit[] = [
	["\t\t!file.startsWith('e2e/') &&", "\t\t!file.startsWith('apps/web/e2e/') &&"]
];

const UNUSED_FUNCTIONS_TEST_EDITS: readonly Edit[] = [
	[
		"{ file: 'e2e/notes.spec.ts', source: 'client.mutation(api.notes.remove, {});' }",
		"{ file: 'apps/web/e2e/notes.spec.ts', source: 'client.mutation(api.notes.remove, {});' }"
	]
];

const PLAYWRIGHT_LIFECYCLE_TEST_EDITS: readonly Edit[] = [
	[
		"\tconst fixture = join(checkout.repository, 'e2e', 'public-lifecycle-probe.spec.ts');\n\tconst ownership = join(checkout.repository, 'e2e', '.auth', 'owned', 'lifecycle-probe');",
		"\tconst web = join(checkout.repository, 'apps', 'web');\n\tconst fixture = join(web, 'e2e', 'public-lifecycle-probe.spec.ts');\n\tconst ownership = join(web, 'e2e', '.auth', 'owned', 'lifecycle-probe');"
	],
	['\t\t\t\tcwd: checkout.repository,', '\t\t\t\tcwd: web,']
];

export const DEV_NOTICE_TEST_EDITS: readonly Edit[] = [
	[
		"JSON.stringify({ command: 'convex', args: process.argv.slice(2) })",
		"JSON.stringify({ command: 'convex', args: process.argv.slice(2), cwd: process.cwd() })"
	],
	[
		"\tconst bin = path.join(repository, 'node_modules', '.bin');",
		"\tconst bin = path.join(repository, 'apps', 'web', 'node_modules', '.bin');"
	],
	[
		"\tmkdirSync(path.join(repository, '.stand-in'));",
		"\tmkdirSync(path.join(repository, 'apps', 'web', '.stand-in'));"
	],
	{
		all: "path.join(checkout().repository, '.stand-in')",
		to: "path.join(checkout().repository, 'apps', 'web', '.stand-in')"
	},
	[
		"\t\t\t\texpect.objectContaining({ command: 'vite', lifecycle: 'dev', restartFiles: 'bun.lock' })\n",
		"\t\t\t\texpect.objectContaining({\n\t\t\t\t\tcommand: 'vite',\n\t\t\t\t\tlifecycle: 'dev',\n\t\t\t\t\trestartFiles: '../../bun.lock',\n\t\t\t\t\tcwd: path.join(checkout().repository, 'apps/web')\n\t\t\t\t})\n"
	],
	[
		"\t\t\t\t\tlifecycle: 'dev:test',\n\t\t\t\t\trestartFiles: 'bun.lock'\n",
		"\t\t\t\t\tlifecycle: 'dev:test',\n\t\t\t\t\trestartFiles: '../../bun.lock',\n\t\t\t\t\tcwd: path.join(checkout().repository, 'apps/web')\n"
	],
	[
		"\t\t\texpect(standIns(command.lines).map(({ command }) => command)).toContain('convex');",
		"\t\t\texpect(standIns(command.lines)).toContainEqual(\n\t\t\t\texpect.objectContaining({\n\t\t\t\t\tcommand: 'convex',\n\t\t\t\t\tcwd: path.join(checkout().repository, 'apps/web')\n\t\t\t\t})\n\t\t\t);"
	],
	["\t\t\t\t\trestartFiles: 'bun.lock',\n", "\t\t\t\t\trestartFiles: '../../bun.lock',\n"]
];

export const CREATED_PROJECT_CASES: Readonly<Record<string, PathLiteralEdits>> = {
	'scripts/convex-usage.test.ts': {
		sha256: 'e69c20c9bda061decd4df6e5f0d60a7df3797195301156ad325e9d4aec002903',
		edits: CONVEX_USAGE_TEST_EDITS
	},
	'scripts/convex-unused-functions.ts': {
		sha256: '7eec37d89da2fa11bd038f7dfdc993f926031ab25ad1f233e68a4c3dfa7bb64b',
		edits: UNUSED_FUNCTIONS_EDITS
	},
	'scripts/convex-unused-functions.test.ts': {
		sha256: '86a91a06ec378c1da384a2419f0c886924e3548fa9ad2ce887587b0b0dc014f2',
		edits: UNUSED_FUNCTIONS_TEST_EDITS
	},
	'scripts/playwright-lifecycle.test.ts': {
		sha256: '0eb8781e7ff7bebcc0df6048125fa9ba9085f0a355a86d6817315c708fd09d9b',
		edits: PLAYWRIGHT_LIFECYCLE_TEST_EDITS
	}
};
