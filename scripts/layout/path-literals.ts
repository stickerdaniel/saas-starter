import type { Edit } from './replacements.ts';
import { WORKSPACES, type StarterWorkspace } from '../../.agents/skills/upstream-sync/layout/v3.ts';
import type { ReadExport, Run as ReadExportRun } from './run.ts';
import { CREATED_PROJECT_CASES, DEV_NOTICE_TEST_EDITS } from './tree/created-project-cases.ts';
import { HARNESS_CASES } from './tree/harness-cases.ts';
import { UNIT_SHARDS_TEST_EDITS } from './tree/unit-shards-test.ts';
import { WORKFLOW_GUARD } from './tree/workflow-guard.ts';
import { WORKFLOW_EDITS } from './workflows.ts';
import { SOURCE_FIXTURE_DIRECTORY } from '../source-tree.ts';

export const I18N_SCAN_IMAGE: ReadonlyArray<
	readonly [workspace: StarterWorkspace, directory: string]
> = [
	['web', 'src/'],
	['ui', 'src/'],
	['product-config', 'src/'],
	['emails', 'src/'],
	['tooling', 'test-setup/'],
	['backend', 'confect/'],
	['backend', 'convex/'],
	['backend', 'convex-components/'],
	['backend', 'shared/']
];

const scanRoot = ([workspace, directory]: (typeof I18N_SCAN_IMAGE)[number]) => {
	const name = directory.slice(0, -1);
	if (workspace === 'web') return 'SCAN_ROOT';
	if (workspace === 'backend') return `path.join(BACKEND_ROOT, '${name}')`;
	return `path.join(packageRoot(import.meta.resolve('${WORKSPACES[workspace].name}/testing/package.json')), '${name}')`;
};

const I18N_SCAN_ROOTS = `const packageRoot = (manifest: string) => path.dirname(fileURLToPath(manifest));
const BACKEND_ROOT = packageRoot(import.meta.resolve('@repo/backend/testing/package.json'));
const CONVEX_ROOTS = ['convex', 'confect'].map((dir) => path.join(BACKEND_ROOT, dir));
const SCAN_ROOTS = [
${I18N_SCAN_IMAGE.map((entry) => `\t${scanRoot(entry)},\n`).join('')}];
`;

const I18N_FLAT_SCAN = { roots: ['src/'], excluded: ['src/i18n/'] };
const I18N_TREE_EXCLUDED = ['apps/web/src/i18n/'];
const I18N_SKIPPED = new Set(['_generated', SOURCE_FIXTURE_DIRECTORY]);
const I18N_READERS =
	'the i18n key scans of apps/web/scripts/i18n-used-keys.test.ts and i18n-orphan-keys.test.ts';

const scanned = (path: string, roots: readonly string[], excluded: readonly string[]) =>
	roots.some((root) => path.startsWith(root)) &&
	!excluded.some((directory) => path.startsWith(directory)) &&
	!path
		.split('/')
		.slice(0, -1)
		.some((segment) => I18N_SKIPPED.has(segment)) &&
	/\.(?:svelte|ts)$/.test(path) &&
	!/\.(?:test|spec)\.ts$/.test(path);

export function i18nScanProblems(
	run: Pick<ReadExportRun, 'flatPaths' | 'table'>,
	image: typeof I18N_SCAN_IMAGE = I18N_SCAN_IMAGE
): string[] {
	const roots = image.map(([workspace, directory]) => `${WORKSPACES[workspace].root}${directory}`);
	return run.flatPaths.flatMap((path) => {
		const to = run.table.place(path)?.to;
		if (!to) return [];
		const flat = scanned(path, I18N_FLAT_SCAN.roots, I18N_FLAT_SCAN.excluded);
		if (flat === scanned(to, roots, I18N_TREE_EXCLUDED)) return [];
		return [
			flat
				? `${path} moves to ${to}, which ${I18N_READERS} do not read; add its directory to I18N_SCAN_IMAGE in scripts/layout/path-literals.ts`
				: `${path} moves to ${to}, which ${I18N_READERS} read, and the flat scans do not; the tree has no exclusion that keeps it out`
		];
	});
}

export interface PathLiteralEdits {
	readonly sha256: string;
	readonly edits: readonly Edit[];
}

export const PATH_LITERAL_EDITS: Readonly<Record<string, PathLiteralEdits>> = {
	...WORKFLOW_EDITS,
	...WORKFLOW_GUARD,
	...HARNESS_CASES,
	...CREATED_PROJECT_CASES,
	'.agents/skills/upstream-sync/scripts/list-upstream-changes.ts': {
		sha256: 'b4e52afc4dc0131d067fd35b132f2870aecca70ee8e21fbc2b5c623db525a4c4',
		edits: [
			[
				'/^src\\/i18n\\/|\\bmessages?\\/|\\.ftl$/',
				'/^(?:packages\\/product-config\\/)?src\\/i18n\\/|\\bmessages?\\/|\\.ftl$/'
			],
			['|^scripts\\/deploy|', '|^(?:apps\\/web\\/)?scripts\\/deploy|']
		]
	},
	'convex.json': {
		sha256: 'a15b05aaf190bde453730f5dbce8950b4d13cac6e88d2388b147b7b51b362bda',
		edits: [['"functions": "src/lib/convex/"', '"functions": "convex/"']]
	},
	'AGENTS.md': {
		sha256: '15a222568fb557217bbbe45d2961645ae9eb9d9ad3929e0f03776af0bfb21d19',
		edits: [
			['`src/lib/confect/convex-env.d.ts`', '`packages/backend/confect/convex-env.d.ts`'],
			[
				'`src/lib/effect/` holds the shared Effect patterns.',
				"`packages/backend/shared/effect/` holds the shared Effect patterns, and `apps/web/src/lib/effect/` the app's client runtime and config."
			]
		]
	},
	'docs/deployment/cloudflare.md': {
		sha256: '58e6f22f9067a1b6f25124a0799cbe87169519fc73d234ba4a75ef3baa148279',
		edits: [
			[
				'| ------------------------------------ | ------------------------------------------- |\n',
				'| ------------------------------------ | ------------------------------------------- |\n| Root directory | `apps/web` |\n'
			]
		]
	},
	'docs/deployment/production.md': {
		sha256: 'a143601e781ff11fca21360b454284b4e921bed945ca1aada1967b738b09c91e',
		edits: [
			[
				'```bash\nbun scripts/cf-prod-deploy.ts\n```',
				'```bash\ncd apps/web && bun scripts/cf-prod-deploy.ts\n```'
			]
		]
	},
	'docs/deployment/self-hosted.md': {
		sha256: '5635f6f1b8d5360c23408ff63bd5c40735772c9a528d9ae30a1acc3791c7fc45',
		edits: [
			[
				'```bash\nbunx varlock run -- bun scripts/deploy.ts\n```',
				'```bash\ncd apps/web && bunx varlock run -- bun scripts/deploy.ts\n```'
			],
			['```bash\nnode build\n```', '```bash\ncd apps/web && node build\n```'],
			[
				'"$PWD/scripts/validate-node-runtime.ts:/probe.ts:ro"',
				'"$PWD/apps/web/scripts/validate-node-runtime.ts:/probe.ts:ro"'
			]
		]
	},
	'docs/deployment/vercel.md': {
		sha256: 'fbe7166ac439854bf9c106046dde82c377cb7033bc0b9e8d3ceb05a46e5bcb50',
		edits: [
			[
				'Connect your repo to [Vercel](https://vercel.com).',
				"Connect your repo to [Vercel](https://vercel.com) and set the project's Root Directory to `apps/web`, where `vercel.json` names the build command."
			]
		]
	},
	'docs/getting-started.md': {
		sha256: 'f26ab97918668ca53d7ecd0b6503ae77010022d1d280925a3b63b1d6a32cf0bb',
		edits: [
			[
				'`bun run test:unit -- email-snapshots.test.ts -u`',
				'`bun run --filter @repo/emails test:files email-snapshots.test.ts -u`'
			]
		]
	},
	'e2e/forgot-reset-password.spec.ts': {
		sha256: '95dd9080dd4634493f015b4b58aac40f8c6552582dc9db08deed81fdf8901073',
		edits: [
			[
				"import path from 'path';\n",
				"import path from 'path';\nimport { fileURLToPath } from 'url';\n"
			],
			[
				"fs.readFileSync(path.join(process.cwd(), 'src', 'i18n', 'en.json'), 'utf-8')",
				"fs.readFileSync(fileURLToPath(import.meta.resolve('@repo/product-config/src/i18n/en.json')), 'utf-8')"
			]
		]
	},
	'e2e/public-convex-http.spec.ts': {
		sha256: 'cd4a999fab7ad88aee87b7907587a0e13de20d2a14a359ecdd4b05229c5200a3',
		edits: [
			[
				"new URL('../src/lib/confect/__goldens__/http-responses.json', import.meta.url)",
				"new URL(import.meta.resolve('@repo/backend/testing/confect/__goldens__/http-responses.json'))"
			]
		]
	},
	'scripts/avatar-inline-route.contract.test.ts': {
		sha256: '9edf6d354b9a40daa6ef85b43c74b018eef3b82b0b33c850edcdfe86efb6ea81',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import * as path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"path.resolve('src/lib/confect/storage.impl.ts')",
				"fileURLToPath(import.meta.resolve('@repo/backend/testing/confect/storage.impl.ts'))"
			],
			[
				"path.resolve('src/lib/confect/http.ts')",
				"fileURLToPath(import.meta.resolve('@repo/backend/testing/confect/http.ts'))"
			]
		]
	},
	'scripts/check-english.test.ts': {
		sha256: 'aabb353c799b8f0d3efdf5f7e9b8f402acf9ecfe8d59c8ce7eef3341146c4aa1',
		edits: [
			[
				"const englishLocale = path.join(ROOT, 'src/i18n/en.json');",
				"const englishLocale = path.join(ROOT, 'packages/product-config/src/i18n/en.json');"
			],
			[
				"expect(identity).toBe('src/i18n/en.json');",
				"expect(identity).toBe('packages/product-config/src/i18n/en.json');"
			],
			[
				"expect(normalizePolicyIdentity('src\\\\i18n\\\\en.json')).toBe('src/i18n/en.json');",
				"expect(normalizePolicyIdentity('packages\\\\product-config\\\\src\\\\i18n\\\\en.json')).toBe(\n\t\t\t'packages/product-config/src/i18n/en.json'\n\t\t);"
			],
			[
				"expect(kindOf(normalizePolicyIdentity('src\\\\i18n\\\\en.json'))).toBe('english-locale');",
				"expect(kindOf(normalizePolicyIdentity('packages\\\\product-config\\\\src\\\\i18n\\\\en.json'))).toBe(\n\t\t\t'english-locale'\n\t\t);"
			]
		]
	},
	'scripts/confect-codegen.test.ts': {
		sha256: '949c9b769ce3915b61a04cedd5b431c8b06fb9ec5c1f1d3301d99745df9141f6',
		edits: [
			{ all: "'src/lib/config/victim.ts'", to: "'shared/victim.ts'" },
			["from '../../../../packages/fields/index';", "from '../../packages/fields/index';"],
			{ all: 'src/lib/confect', to: 'confect' }
		]
	},
	'scripts/confect-codegen.closure.test.ts': {
		sha256: '709dd8a3e9060b4a4a8f63c03bb9d38db83d92fb02ca72e26edfc769f69b7964',
		edits: [
			{ all: 'src/lib/confect', to: 'confect' },
			{ all: 'src/lib/emails/generated', to: 'src/generated' }
		]
	},
	'scripts/confect-codegen.ts': {
		sha256: '322975403edb36dea75ede118d2494f749a17209ac5f992cbe944c849a774253',
		edits: [
			["export const CONFECT_DIR = 'src/lib/confect';", "export const CONFECT_DIR = 'confect';"],
			["export const CONVEX_DIR = 'src/lib/convex';", "export const CONVEX_DIR = 'convex';"],
			[
				"\t'src/lib/emails/generated',\n\t'src/lib/confect/convex-env.d.ts',\n\t'src/lib/confect/support/instructions.generated.ts',\n",
				"\t'src/generated',\n\t'confect/convex-env.d.ts',\n\t'confect/support/instructions.generated.ts',\n"
			]
		]
	},
	'scripts/confect-dev.test.ts': {
		sha256: 'b856f80af567ebb48cfdb47cf32a9ee75c4030ed1af8f8f9eb1b590589907b28',
		edits: [
			["['src/lib/dev/features.ts', 'source'],", "['shared/dev/features.ts', 'source'],"],
			["['src/routes/+page.svelte', 'source'],", "['shared/dev/notice.ts', 'source'],"],
			{ all: 'src/lib/confect', to: 'confect' },
			{ all: 'src/lib/convex', to: 'convex' }
		]
	},
	'scripts/confect-dev.ts': {
		sha256: 'e2c7663c526501464912f83e60044551963a6ede73ccf6a6a6e6e489538a5bf3',
		edits: [
			[
				"import { lstatSync, readFileSync, realpathSync, rmSync, watch, type FSWatcher } from 'node:fs';",
				"import {\n\texistsSync,\n\tlstatSync,\n\treadFileSync,\n\trealpathSync,\n\trmSync,\n\twatch,\n\ttype FSWatcher\n} from 'node:fs';"
			],
			[
				'const STARTUP_DEADLINE_MS = 300_000;',
				"const BACKEND_ROOT = path.resolve(import.meta.dirname, '..');\nconst SOURCE_DIRECTORIES = ['confect', 'convex', 'convex-components', 'shared'];\nconst STARTUP_DEADLINE_MS = 300_000;"
			],
			[
				"const GENERATED_PROMPT = 'src/lib/confect/support/instructions.generated.ts';",
				"const GENERATED_PROMPT = 'confect/support/instructions.generated.ts';"
			],
			[
				"\tif (!file.startsWith('src/')) return 'ignored';",
				"\tif (!SOURCE_DIRECTORIES.some((directory) => file.startsWith(`${directory}/`))) return 'ignored';"
			],
			[
				"\tconst source = watch(path.join(checkout, 'src'), { recursive: true }, (_event, filename) => {\n\t\tif (filename === null) handlers.onSource();\n\t\telse dispatch(`src/${slashed(filename.toString())}`);\n\t});\n",
				'\tconst sources = SOURCE_DIRECTORIES.filter((directory) =>\n\t\texistsSync(path.join(checkout, directory))\n\t).map((directory) =>\n\t\twatch(path.join(checkout, directory), { recursive: true }, (_event, filename) => {\n\t\t\tif (filename === null) handlers.onSource();\n\t\t\telse dispatch(`${directory}/${slashed(filename.toString())}`);\n\t\t})\n\t);\n'
			],
			[
				'\t\tsource,\n\t\t...[...directories]',
				'\t\t...sources,\n\t\t...edges,\n\t\t...[...directories]'
			],
			[
				'\tconst directories = new Set([...named.keys()].map((file) => path.dirname(file)));\n',
				"\tconst edges = edgeDirectories(checkout).map((directory) =>\n\t\twatch(directory, { recursive: true }, (_event, filename) => {\n\t\t\tif (filename === null) handlers.onSource();\n\t\t\telse if (\n\t\t\t\t!slashed(filename.toString()).split('/').includes('node_modules') &&\n\t\t\t\tchanged(path.join(directory, filename.toString()))\n\t\t\t)\n\t\t\t\thandlers.onSource();\n\t\t})\n\t);\n\tconst directories = new Set([...named.keys()].map((file) => path.dirname(file)));\n"
			],
			[
				'export function watchCheckout(',
				"function edgeDirectories(root: string): string[] {\n\tconst manifest = path.join(root, 'package.json');\n\tif (!existsSync(manifest)) return [];\n\tconst { dependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8')) as {\n\t\tdependencies?: Record<string, string>;\n\t};\n\treturn Object.entries(dependencies).flatMap(([name, version]) => {\n\t\tconst link = path.join(root, 'node_modules', name);\n\t\treturn version.startsWith('workspace:') && existsSync(link) ? [realpathSync.native(link)] : [];\n\t});\n}\n\nexport function watchCheckout("
			],
			{ all: '\troot = process.cwd()\n', to: '\troot = BACKEND_ROOT\n' },
			[
				"\tconst statusFile = path.join(root, '.convex', files.status);\n\tconst urlFile = path.join(root, '.convex', files.backendUrl);\n",
				"\tconst statusFile = path.join(process.cwd(), '.convex', files.status);\n\tconst urlFile = path.join(process.cwd(), '.convex', files.backendUrl);\n"
			],
			[
				'\t\tconst adminKey = readAdminKey(root, mode);',
				'\t\tconst adminKey = readAdminKey(process.cwd(), mode);'
			]
		]
	},
	'scripts/confect-parity.test.ts': {
		sha256: '1fb34f6d98d979183ca05c23237060f8b81a4fb63d1e9420f68b33ddad1e9898',
		edits: [["'src/lib/confect/_generated/components.ts'", "'confect/_generated/components.ts'"]]
	},
	'scripts/deploy.ts': {
		sha256: '758edba37b7376c9d414dd013f9d73687449034d9e9415945b28a1e400764204',
		edits: [
			[
				"import { colors } from './deploy/utils';\n",
				"import { fileURLToPath } from 'node:url';\nimport { colors } from './deploy/utils';\n"
			],
			[
				'export async function main(',
				"const BACKEND_ROOT = fileURLToPath(\n\tnew URL('..', import.meta.resolve('@repo/backend/scripts/confect-codegen.ts'))\n);\n\nexport async function main("
			],
			[
				'(options.confectPreflight ?? confectPreflight)(process.cwd(), {',
				'(options.confectPreflight ?? confectPreflight)(BACKEND_ROOT, {'
			]
		]
	},
	'scripts/deploy/pipeline.test.ts': {
		sha256: 'd6879ee08b4e1b4a23f455073cb06e1d88f6d9e0676f54deacc25916e2a9fe88',
		edits: [
			[
				'// @vitest-environment node\n',
				"// @vitest-environment node\nimport { existsSync } from 'node:fs';\nimport { join } from 'node:path';\n"
			],
			[
				"describe('deployment pipeline', () => {\n",
				"describe('deployment pipeline', () => {\n\tit('gives the Confect preflight the directory of the backend sources', async () => {\n\t\tconst h = harness();\n\t\tconst roots: string[] = [];\n\t\tawait main(h.execution, {\n\t\t\t...h.options,\n\t\t\tconfectPreflight: async (root) => {\n\t\t\t\troots.push(root);\n\t\t\t\treturn { added: [], changed: [], removed: [] };\n\t\t\t}\n\t\t});\n\t\texpect(\n\t\t\troots.map((root) => ['confect', 'convex/schema.ts'].every((path) => existsSync(join(root, path))))\n\t\t).toEqual([true]);\n\t});\n"
			]
		]
	},
	'scripts/dev-lockfile.test.ts': {
		sha256: 'c5a894a49afe0770ca05281a8bd1beb32d070f4a649ebc4e216badb668e6d696',
		edits: [
			[
				"const READER = path.join(ROOT, 'scripts/dev-restart-files.ts');",
				"const READER = path.join(ROOT, 'apps/web/scripts/dev-restart-files.ts');"
			],
			[
				"\t'scripts/dev.ts',\n\t'scripts/dev-test.ts',\n\t'scripts/dev-convex-cloud.ts',\n\t'scripts/dev-cloud.ts'\n];",
				"\t'apps/web/scripts/dev.ts',\n\t'apps/web/scripts/dev-test.ts',\n\t'apps/web/scripts/dev-convex-cloud.ts',\n\t'apps/web/scripts/dev-cloud.ts'\n];"
			]
		]
	},
	'scripts/env-schema-parity.contract.test.ts': {
		sha256: '76861b8bd14c41b38b7d8183ca40c06ef28b79507e59732fd3f8ee761da51fd8',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import * as path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"fs.readFileSync(path.join(ROOT, '.env-convex.schema'), 'utf-8')",
				"fs.readFileSync(fileURLToPath(import.meta.resolve('@repo/backend/.env-convex.schema')), 'utf-8')"
			],
			[
				"fs.readFileSync(path.join(ROOT, 'src/lib/convex/convex.config.ts'), 'utf-8')",
				"fs.readFileSync(\n\t\tfileURLToPath(import.meta.resolve('@repo/backend/testing/convex/convex.config.ts')),\n\t\t'utf-8'\n\t)"
			]
		]
	},
	'scripts/generate-authored-content.test.ts': {
		sha256: '28a064073160fc128e90d7de749f8ead7daad567a7af36dbc94579c6a390e48e',
		edits: [
			{ all: "'src/lib/confect/", to: "'confect/" },
			{ all: "'src/lib/convex/", to: "'convex/" }
		]
	},
	'scripts/generate-convex.ts': {
		sha256: '0cebaba17fb28877be8db608abbc81d00e68d8a10b361cb4b34e4e63b99e3731',
		edits: [
			[
				"path.join(PROJECT_DIR, 'src/lib/convex/_generated/api.d.ts')",
				"path.join(PROJECT_DIR, 'convex/_generated/api.d.ts')"
			]
		]
	},
	'scripts/git-context.staged-files.test.ts': {
		sha256: '11345a2916f928c25426aa65a2bc60d8411b976e97f29e5328826edaa76cf146',
		edits: [
			[
				"const HELPER = resolve(process.cwd(), 'scripts/git-context.ts');",
				"const HELPER = resolve(import.meta.dirname, 'git-context.ts');"
			]
		]
	},
	'scripts/i18n-orphan-keys.test.ts': {
		sha256: '0791df3871dc4dab3c117d121e53f18a30154641e2f5450593868fb1392a2f58',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import * as path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"const SCAN_ROOT = path.resolve('src');\n",
				"const SCAN_ROOT = path.resolve(import.meta.dirname, '../src');\n"
			],
			[
				"const CONVEX_ROOTS = ['convex', 'confect'].map((dir) => path.join(SCAN_ROOT, 'lib', dir));\n",
				I18N_SCAN_ROOTS
			],
			[
				'for (const file of walk(SCAN_ROOT)) {',
				'for (const file of SCAN_ROOTS.flatMap((root) => walk(root))) {'
			]
		]
	},
	'scripts/i18n-primitive-keys.test.ts': {
		sha256: 'eb34ea002645103baf2fb4518e45d1772ac3681cc61b2e2a6d61b2722bc73ff1',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import * as path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"const PRIMITIVES = path.resolve('src/lib/components/ui');",
				"const PRIMITIVES = path.join(\n\tpath.dirname(fileURLToPath(import.meta.resolve('@repo/ui/testing/package.json'))),\n\t'src/components/ui'\n);"
			]
		]
	},
	'scripts/i18n-used-keys.test.ts': {
		sha256: '1bdb7818f4c171c4a66d3f1f2fc8147328d90499de98da21533db42f84b6d2ce',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import * as path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"const SCAN_ROOT = path.resolve('src');\n",
				"const SCAN_ROOT = path.resolve(import.meta.dirname, '../src');\n"
			],
			[
				"const CONVEX_ROOTS = ['convex', 'confect'].map((dir) => path.join(SCAN_ROOT, 'lib', dir));\n",
				I18N_SCAN_ROOTS
			],
			[
				'for (const file of walk(SCAN_ROOT)) {',
				'for (const file of SCAN_ROOTS.flatMap((root) => walk(root))) {'
			]
		]
	},
	'scripts/dev-lockfile-notice.test.ts': {
		sha256: 'fb9c337aba2977077ab8a353bc7cae218dd04cb7f5b275c43a8f7a544ea3df08',
		edits: [
			[
				"const LOCKFILE_NOTICE = '[confect-dev] bun.lock changed. Restart the dev server to apply it.';",
				"const LOCKFILE_NOTICE =\n\t'[confect-dev] ../../bun.lock changed. Restart the dev server to apply it.';"
			],
			[
				"const INSTALLED = ['src/lib/emails/generated'];",
				"const INSTALLED = ['packages/emails/src/generated'];"
			],
			[
				"path.join('..', '..', 'scripts', 'local-convex-env.ts')",
				"path.join('..', '..', '..', '..', 'packages', 'backend', 'scripts', 'local-convex-env.ts')"
			],
			[
				"['run', script]",
				"script === 'dev' ? ['run', script] : ['run', '--cwd', 'apps/web', script]"
			],
			[
				'lines.push(...parts.map((line) => line.trimEnd()));',
				"lines.push(...parts.map((line) => line.replace(/^@repo\\/web [\\w:]+: /, '').trimEnd()));"
			],
			["'package.json',\n", "'packages/backend/package.json',\n"],
			["original('package.json')", "original('packages/backend/package.json')"],
			[
				"rewrite('convex.json', Buffer.concat([original('convex.json'), Buffer.from('\\n')]));",
				"rewrite(\n\t\t'packages/backend/convex.json',\n\t\tBuffer.concat([original('packages/backend/convex.json'), Buffer.from('\\n')])\n\t);"
			],
			{
				all: "rewrite('vite.config.ts', Buffer.concat([original('vite.config.ts'), Buffer.from('\\n')]));",
				to: "rewrite(\n\t'apps/web/vite.config.ts',\n\tBuffer.concat([original('apps/web/vite.config.ts'), Buffer.from('\\n')])\n);"
			},
			{ all: "noticeOf('vite.config.ts')", to: "noticeOf('../../apps/web/vite.config.ts')" },
			[
				'cwd: checkout().repository\n\t\t\t\t})',
				"cwd: path.join(checkout().repository, 'apps/web')\n\t\t\t\t})"
			],
			...DEV_NOTICE_TEST_EDITS
		]
	},
	'scripts/create-saas-starter.integration.test.ts': {
		sha256: '5025cdf2f227a3062eb18d9392a901fc89b5d7c6e77ed582e96c57576b444b1a',
		edits: [
			[
				"import { afterEach, describe, expect, it, vi } from 'vitest';",
				"import { afterEach, describe, expect, it, vi } from 'vitest';\nimport { flatLiveSource } from './flat-live-source';"
			],
			[
				"\t\t\tconst live = ['scripts/template-setup.ts', 'src/lib/content/legal-metadata.ts'];\n",
				"\t\t\tconst live = ['scripts/template-setup.ts', 'src/lib/content/legal-metadata.ts'];\n\t\t\tconst imported = [\n\t\t\t\t'scripts/export-profile.ts',\n\t\t\t\t'scripts/path-sets.ts',\n\t\t\t\t'static/manifest.webmanifest',\n\t\t\t\t'src/app.html',\n\t\t\t\t'src/lib/docs/catalog.ts'\n\t\t\t];\n\t\t\tconst flatFiles = [...canonical, ...live, ...imported];\n"
			],
			[
				'return { ...entry, data: readFileSync(path.join(root, relative)) };',
				'return { ...entry, data: flatLiveSource(root, relative, flatFiles) };'
			],
			{
				from: '\t\t\tfor (const relative of [\n',
				until: '\t\t\t\tentries.push({\n\t\t\t\t\tpath: `root/${relative}`,',
				to: '\t\t\tfor (const relative of imported) {\n'
			},
			[
				'data: readFileSync(path.join(root, relative))\n',
				'data: flatLiveSource(root, relative, flatFiles)\n'
			]
		]
	},
	'scripts/convex-goldens.ts': {
		sha256: 'a165334e07e7bc2fd6bc25e66ad3400f760b38156e74a594dd326634f1e4ccbe',
		edits: [
			["const CONVEX_ROOT = 'src/lib/convex';", "const CONVEX_ROOT = 'convex';"],
			[
				"const SPEC_MODULE = 'src/lib/confect/_generated/spec.ts';",
				"const SPEC_MODULE = 'confect/_generated/spec.ts';"
			]
		]
	},
	'scripts/convex-goldens.test.ts': {
		sha256: 'b624eee4448d53f15059787aefcfe355bf1d87ae46ddc4525b2cf7865e8cae8f',
		edits: [{ all: 'src/lib/convex', to: 'convex' }]
	},
	'scripts/convex-references.test.ts': {
		sha256: 'c7296c231d06395ef380dd55f5379f83cbc45baa0e58d428d52316fa1f70eedd',
		edits: [
			[
				"path.join(ROOT, 'src/lib/convex/tsconfig.json'),",
				"path.join(ROOT, 'convex/tsconfig.json'),"
			]
		]
	},
	'scripts/e2e-workflow.test.ts': {
		sha256: '6184174d86f05c5397faa6118eb26da26735be9a1ece60eb70f5335a1eb8b551',
		edits: [
			{
				all: "startsWith('bun scripts/e2e-ci.ts ')",
				to: "startsWith('bun apps/web/scripts/e2e-ci.ts ')"
			}
		]
	},
	'scripts/template-setup.integration.test.ts': {
		sha256: 'f5324a37a2a8063a010a5a1b93cf51ccd9b6e7d95a3a2908f63ade85bdcff5bc',
		edits: [
			[
				"import { reduceManifest } from './export-profile';",
				"import { reduceManifest } from './export-profile';\nimport { flatLiveSource } from './flat-live-source';"
			],
			[
				'\t\telse\n\t\t\tcpSync(\n\t\t\t\tjoin(ROOT, LIVE_FILES.has(rel) ? rel : `scripts/__fixtures__/template-setup/${rel}`),\n\t\t\t\tdest\n\t\t\t);',
				'\t\telse if (LIVE_FILES.has(rel)) writeFileSync(dest, flatLiveSource(ROOT, rel, FIXTURE_FILES));\n\t\telse cpSync(join(ROOT, `scripts/__fixtures__/template-setup/${rel}`), dest);'
			],
			[
				"layout.manifest(readFileSync(join(ROOT, 'package.json'), 'utf-8'))",
				"layout.manifest(\n\t\t\t\treadFileSync(join(ROOT, 'scripts/__fixtures__/template-setup/v2/package.json'), 'utf-8')\n\t\t\t)"
			],
			{
				all: "cpSync(join(ROOT, 'src/lib/config/legal.ts'), at(dir, 'src/lib/config/legal.ts'));",
				to: "writeFileSync(\n\t\t\tat(dir, 'src/lib/config/legal.ts'),\n\t\t\tflatLiveSource(ROOT, 'src/lib/config/legal.ts', FIXTURE_FILES)\n\t\t);"
			},
			[
				"cpSync(join(ROOT, 'src/lib/config/legal.ts'), at(firstRunDir, 'src/lib/config/legal.ts'));",
				"writeFileSync(\n\t\t\tat(firstRunDir, 'src/lib/config/legal.ts'),\n\t\t\tflatLiveSource(ROOT, 'src/lib/config/legal.ts', FIXTURE_FILES)\n\t\t);"
			]
		]
	},
	'scripts/lighthouse-budget.test.ts': {
		sha256: '977a24acb89c1573629050e5dc91f82e940c3d50e1a55a236c6d0a94750200bd',
		edits: [
			[
				"import { join, relative } from 'node:path';",
				"import { join, posix, relative } from 'node:path';"
			],
			[
				"\t\t\t\t'e2e/landing.spec.ts',\n\t\t\t\t'scripts/lighthouse-budget.test.ts',\n",
				"\t\t\t\t'apps/web/e2e/landing.spec.ts',\n\t\t\t\t'apps/web/scripts/lighthouse-budget.test.ts',\n"
			],
			[
				"\t\t\t\t'src/lib/foo.test.ts',\n\t\t\t\t'src/lib/convex/users.spec.ts',\n\t\t\t\t'src/lib/test-fixtures/card.json'\n",
				"\t\t\t\t'apps/web/src/lib/foo.test.ts',\n\t\t\t\t'packages/backend/convex/users.spec.ts',\n\t\t\t\t'apps/web/src/lib/test-fixtures/card.json'\n"
			],
			[
				"\t\t\t.map((file) => relative(repoRoot, file))\n\t\t\t.filter((file) => file.startsWith('src/'));\n\n\t\texpect(scanned).toContain('src/routes/+layout.svelte');",
				"\t\t\t.map((file) => posix.join('apps/web', relative(repoRoot, file)))\n\t\t\t.filter((file) => !file.includes('node_modules/'));\n\n\t\texpect(scanned).toContain('apps/web/src/routes/+layout.svelte');"
			],
			[
				"\t\t\t'src/routes/layout.css',\n\t\t\t'src/lib/content/about.md',\n\t\t\t'src/lib/confect/users.spec.ts',\n\t\t\t'src/lib/components/tables/test-fixtures/TableScrollHarness.svelte',\n",
				"\t\t\t'apps/web/src/routes/layout.css',\n\t\t\t'apps/web/src/lib/content/about.md',\n\t\t\t'packages/backend/confect/users.spec.ts',\n\t\t\t'apps/web/src/lib/components/tables/test-fixtures/TableScrollHarness.svelte',\n"
			],
			[
				"\t\t\t'scripts/lighthouse-budget.ts',\n\t\t\t'lighthouse-budget.json',\n",
				"\t\t\t'apps/web/scripts/lighthouse-budget.ts',\n\t\t\t'apps/web/lighthouse-budget.json',\n"
			]
		]
	},
	'scripts/docs-source-links.test.ts': {
		sha256: 'b41e72a3ff7e495583a9b3bcdf08a1c34d326c57f120653f2ba8bb3755be97ed',
		edits: [
			[
				"import { FLAT_TREE, inPathSets } from '../packages/tooling/src/path-sets';",
				"import { inPathSets } from '../packages/tooling/src/path-sets';"
			],
			['const { creator } = SETUP_LAYOUTS[2];', 'const { creator, tree } = SETUP_LAYOUTS[3];'],
			["inPathSets(FLAT_TREE, file, ['tests'])", "inPathSets(tree, file, ['tests'])"]
		]
	},
	'scripts/check-autumn-config.test.ts': {
		sha256: '8b9ea14b47ad2fd67f815b1f097ff88abd5d36cab545fa4524f49166a29ab55b',
		edits: [
			[
				"\t\t\twriteFileSync(\n\t\t\t\tpath.join(directory, 'autumn.config.ts'),",
				"\t\t\tconst backend = path.join(directory, 'node_modules/@repo/backend');\n\t\t\tmkdirSync(backend, { recursive: true });\n\t\t\twriteFileSync(path.join(backend, 'package.json'), '{ \"name\": \"@repo/backend\" }\\n');\n\t\t\twriteFileSync(\n\t\t\t\tpath.join(backend, 'autumn.config.ts'),"
			]
		]
	},
	'scripts/lighthouse-budget.ts': {
		sha256: '7e2715f1d1bcc42f18bff68bafac710577c47654efa825eab44aa41024300bea',
		edits: [
			[
				"import { FLAT_TREE, inPathSets } from '@repo/tooling/src/path-sets.ts';",
				"import { inPathSets, type Tree } from '@repo/tooling/src/path-sets.ts';"
			],
			[
				'const LANDING_INDEPENDENT = [\n\t/^docs\\//,\n\t/^(?!src\\/).*\\.md$/,\n\t/^e2e\\//,\n\t/^(?!src\\/).*\\.(?:test|spec)\\.ts$/,\n\t/^(?!src\\/)(?:.*\\/)?test-fixtures\\//,\n',
				"const SOURCES =\n\t'(?:apps/web/src|packages/backend/(?:confect|convex|convex-components|shared)|packages/(?:emails|product-config|ui)/src)/';\nconst LANDING_INDEPENDENT = [\n\t/^docs\\//,\n\tnew RegExp(`^(?!${SOURCES}).*\\\\.md$`),\n\t/^apps\\/web\\/e2e\\//,\n\tnew RegExp(`^(?!${SOURCES}).*\\\\.(?:test|spec)\\\\.ts$`),\n\tnew RegExp(`^(?!${SOURCES})(?:.*\\\\/)?test-fixtures\\\\/`),\n"
			],
			[
				"const isTestSource = (file: string) =>\n\tfile.startsWith('src/') && inPathSets(FLAT_TREE, file, ['tests']);",
				"const SOURCE_WORKSPACES: Tree = {\n\tlayout: 'workspace',\n\tworkspaces: [\n\t\t'apps/web/',\n\t\t'packages/backend/',\n\t\t'packages/ui/',\n\t\t'packages/emails/',\n\t\t'packages/product-config/'\n\t]\n};\n\nconst isTestSource = (file: string) =>\n\tnew RegExp(`^${SOURCES}`).test(file) && inPathSets(SOURCE_WORKSPACES, file, ['tests']);"
			],
			[
				"fs.readFileSync(path.join(process.cwd(), BUDGET_FILE), 'utf8')",
				"fs.readFileSync(path.join(import.meta.dirname, '..', BUDGET_FILE), 'utf8')"
			]
		]
	},
	'scripts/prerender-sync.test.ts': {
		sha256: '0f84e436a0110f2e2d3ded6a4b968684d1d96af418338e54c08b9c464399a105',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import * as path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"import {\n\tassertLocaleFiles,\n\trenderLanguageCodes,\n\trenderStaticTranslations,\n\trenderBrowserTranslations,\n\trenderErrorTranslations,\n\trenderWranglerConfig\n} from './sync-locales';\n",
				"import {\n\tassertLocaleFiles,\n\trenderStaticTranslations\n} from '@repo/product-config/testing/scripts/sync-locales.ts';\nimport {\n\trenderLanguageCodes,\n\trenderBrowserTranslations,\n\trenderErrorTranslations,\n\trenderWranglerConfig\n} from './sync-locales';\n"
			],
			[
				"path.resolve('src/lib/i18n/static-translations.generated.ts')",
				"fileURLToPath(\n\t\t\t\timport.meta.resolve('@repo/product-config/src/i18n/static-translations.generated.ts')\n\t\t\t)"
			]
		]
	},
	'scripts/path-sets.ts': {
		sha256: '1dd25249632ee7bccf149959a44ac082d5bc648ad5bbc6d20ce8ea89a2cf190e',
		edits: [
			[
				"\t\t\t\t\t'@confect/server',\n\t\t\t\t\t'@sentry/core',\n",
				"\t\t\t\t\t'@confect/server',\n\t\t\t\t\t'@repo/emails',\n\t\t\t\t\t'@sentry/core',\n"
			]
		]
	},
	'scripts/upstream-report-scope.ts': {
		sha256: '9d8ea3f24342259e68b5c552c59b6ba5a278e164127e67fe0a7d45e66373021a',
		edits: [
			["\t'scripts/vitest-settings.ts',\n", "\t'packages/tooling/src/vitest-settings.ts',\n"],
			[
				"\t// A root workspace; the frozen install needs its manifest on disk.\n\t'packages/eslint-plugin/package.json',\n",
				"\t// A root workspace and the workspace it depends on; the frozen install needs each manifest on disk.\n\t'packages/eslint-plugin/package.json',\n\t'packages/tooling/package.json',\n"
			]
		]
	},
	'scripts/validate-convex-env.ts': {
		sha256: '3eebc704618c3d152c2530d37c81b5a81cb864bce727d9800be7d7b49c22db4f',
		edits: [
			["import * as path from 'node:path';\n", "import { fileURLToPath } from 'node:url';\n"],
			[
				"fs.readFileSync(path.resolve('.env-convex.schema'), 'utf-8')",
				"fs.readFileSync(fileURLToPath(import.meta.resolve('@repo/backend/.env-convex.schema')), 'utf-8')"
			]
		]
	},
	'scripts/vitest-settings.ts': {
		sha256: '18c6a1a86b5e4f2f49806246692e5962f0b206aa65e38098421e650f951e42fc',
		edits: [
			[
				'export const toolingTestSettings = {',
				"export const jsdomAnimationFrameSetup = fileURLToPath(\n\tnew URL('../test-setup/jsdom-animation-frame.ts', import.meta.url)\n);\n\nexport const toolingTestSettings = {"
			]
		]
	},
	'scripts/workflow-artifacts.test.ts': {
		sha256: '78d824a1487414c0ebd691267ec4dccd09a71649cdee08bb0922b440e1313517',
		edits: [
			[
				"path.resolve(import.meta.dirname, '../vite.config.ts')",
				"path.resolve(import.meta.dirname, '../apps/web/vite.config.ts')"
			],
			...UNIT_SHARDS_TEST_EDITS
		]
	},
	'src/lib/components/LanguageSwitcher.svelte.test.ts': {
		sha256: '3ce5a56f5c9112b154de0ee974470a10e4188b08a0a7c63f70c9e4a59e341393',
		edits: [
			{
				all: "vi.doUnmock('./ui/language-switcher/language-switcher.svelte');",
				to: "vi.doUnmock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');"
			}
		]
	},
	'src/lib/emails/__tests__/email-snapshots.test.ts': {
		sha256: 'c5bd26333d5d6f70e2f7a69e7fe869462587aead608553074fe9b054b1a93dc3',
		edits: [
			[
				"vite.ssrLoadModule('/src/lib/config/legal.ts')",
				"vite.ssrLoadModule('@repo/product-config/src/config/legal.ts')"
			],
			[
				"vite.ssrLoadModule('/src/lib/emails/renderer.ts')",
				"vite.ssrLoadModule('/src/renderer.ts')"
			],
			[
				'vite.ssrLoadModule(`/src/lib/emails/templates/${name}.svelte`)',
				'vite.ssrLoadModule(`/src/templates/${name}.svelte`)'
			]
		]
	},
	'src/lib/components/ui/test-fixtures/tailwind-scan.ts': {
		sha256: '6503aa350960e1fd02d2c3028191b06d96a3b4184226358d52be00fa09aefe76',
		edits: [
			[
				"import { FLAT_TREE, inPathSets } from '@repo/tooling/src/path-sets.ts';",
				"import { inPathSets, type Tree } from '@repo/tooling/src/path-sets.ts';"
			],
			[
				"const checkout = realpathSync(resolve(primitivesDirectory, '../../../..'));",
				"const checkout = realpathSync(resolve(primitivesDirectory, '../../../../..'));"
			],
			[
				"const isTestSource = (file: string) => inPathSets(FLAT_TREE, repositoryPath(file), ['tests']);",
				"const WORKSPACES: Tree = {\n\tlayout: 'workspace',\n\tworkspaces: [\n\t\t'apps/web/',\n\t\t'packages/backend/',\n\t\t'packages/ui/',\n\t\t'packages/emails/',\n\t\t'packages/product-config/',\n\t\t'packages/tooling/',\n\t\t'packages/eslint-plugin/',\n\t\t'packages/create-saas-starter/'\n\t]\n};\nconst isTestSource = (file: string) =>\n\tinPathSets(WORKSPACES, repositoryPath(file), ['tests']);"
			]
		]
	},
	'src/lib/components/upload-guard-notice.test.ts': {
		sha256: 'aaba00573dc199c3fafd1cebf209dfa782b9e0dda81a288d407f96b5e4967d46',
		edits: [
			{
				all: "vi.doUnmock('./ui/sonner/sonner.svelte');",
				to: "vi.doUnmock('@repo/ui/testing/src/components/ui/sonner/sonner.svelte');"
			}
		]
	},
	'src/lib/docs/catalog.test.ts': {
		sha256: '5215fab2b8c1d66525a9f43ca2ca76fd22c159c50b0db2928669f18fc94312c7',
		edits: [
			[
				"import { readdirSync } from 'node:fs';\n",
				"import { readdirSync } from 'node:fs';\nimport path from 'node:path';\n"
			],
			[
				"readdirSync('docs', {",
				"readdirSync(path.resolve(import.meta.dirname, '../../../../../docs'), {"
			]
		]
	},
	'src/lib/docs/links.test.ts': {
		sha256: '5be4dfef58c0720eabb905439c5230fbc0b1d2537f19086c13087a8a37550961',
		edits: [
			[
				"import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';\n",
				"import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';\nimport path from 'node:path';\n"
			],
			[
				"...markdownFiles('docs'),",
				"...markdownFiles(path.resolve(import.meta.dirname, '../../../../../docs')),"
			]
		]
	},
	'src/lib/docs/source.server.ts': {
		sha256: 'c402f84afb5337bc01f9877237437b6b9e119f4a224f09a2fa704dfbb85d96c0',
		edits: [
			["'/docs/**/*.md'", "'../../../../../docs/**/*.md'"],
			["'/docs/assets/*'", "'../../../../../docs/assets/*'"]
		]
	},
	'src/lib/docs/source.ts': {
		sha256: '1cc2b8e334056dd37453d99d6bc1689fe3f9886414a84d32f6279c780a3bf9cb',
		edits: [['[path.slice(1), value]', "[path.replace(/^(?:\\.\\.\\/)+|^\\//, ''), value]"]]
	},
	'src/routes/layout-css.test.ts': {
		sha256: '213f55319c80f4c70f3a775a3747f0a636c9412410101eca8eb347cc0a4a755d',
		edits: [
			[
				"'src/lib/components/tables/test-fixtures/TableScrollHarness.svelte'",
				"'apps/web/src/lib/components/tables/test-fixtures/TableScrollHarness.svelte'"
			]
		]
	},
	'src/routes/layout-contrast.test.ts': {
		sha256: '7ad046826475ac603230cf967d3cd0d8d30d6a1262026851e39113df927515ff',
		edits: [
			["import path from 'node:path';\n", "import { fileURLToPath } from 'node:url';\n"],
			[
				"readFileSync(path.resolve('src/lib/components/ui/tokens.css'), 'utf8')",
				"readFileSync(\n\tfileURLToPath(import.meta.resolve('@repo/ui/tokens.css')),\n\t'utf8'\n)"
			]
		]
	},
	'src/routes/layout.motion-hooks.test.ts': {
		sha256: 'ff3becd09d7800ecb8e293fa1d6432610e65204ad0885393cc148fba51ad4474',
		edits: [
			[
				"import { join } from 'node:path';\n",
				"import { join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"readFileSync(join(root, 'src/lib/components/ui/tokens.css'), 'utf8')",
				"readFileSync(\n\tfileURLToPath(import.meta.resolve('@repo/ui/tokens.css')),\n\t'utf8'\n)"
			]
		]
	},
	'scripts/vitest-sequencer.contract.test.ts': {
		sha256: '71f63e837835c8b81c9ca1c22f18cf04ed49c991cd30e37f6cfb990b65f08252',
		edits: [
			[
				"import { creatorPackageState, FLAT_CHECK_LAYOUT } from './static-checks';",
				"import { creatorPackageState } from './static-checks';\nimport { WORKSPACE_CHECK_LAYOUT } from './workspace-check-layout';"
			],
			['creatorPackageState(FLAT_CHECK_LAYOUT)', 'creatorPackageState(WORKSPACE_CHECK_LAYOUT)'],
			[
				"const suite = 'scripts/playwright-selection.test.ts';",
				"const suite = 'scripts/static-checks.test.ts';"
			],
			[
				"import { HEAVY_TOOLING_SUITES, HeavySuiteSequencer, heavySuiteSequencer } from '../apps/web/scripts/vitest-sequencer';",
				"import { HEAVY_TOOLING_SUITES, HeavySuiteSequencer } from './heavy-suites';\nimport {\n\tHEAVY_TOOLING_SUITES as WEB_HEAVY_TOOLING_SUITES,\n\theavySuiteSequencer\n} from '../apps/web/scripts/vitest-sequencer';"
			],
			[
				'exclude: [...sharedTestSettings.exclude, ...toolingTestSettings.exclude]',
				"exclude: [...sharedTestSettings.exclude, ...toolingTestSettings.exclude, 'apps/**', 'packages/**']"
			],
			[
				"\ndescribe('heavy suites of a checkout', () => {",
				"\nconst WEB_CHECKOUT: Checkout = {\n\tdiscovered: new Set(\n\t\tawait glob([...configDefaults.include], {\n\t\t\tdot: true,\n\t\t\tcwd: path.join(ROOT, 'apps/web'),\n\t\t\tignore: [...sharedTestSettings.exclude, ...toolingTestSettings.exclude],\n\t\t\texpandDirectories: false\n\t\t})\n\t),\n\tcreator: CHECKOUT.creator\n};\n\ndescribe('heavy suites of a checkout', () => {"
			],
			[
				"\tit('deals the suites of the supplied list in its order', async () => {",
				"\tit('lists only tooling test files of the web app in its list', () => {\n\t\texpect(new Set(WEB_HEAVY_TOOLING_SUITES).size, 'duplicate entries').toBe(\n\t\t\tWEB_HEAVY_TOOLING_SUITES.length\n\t\t);\n\t\texpect(\n\t\t\theavySuitesOf(WEB_HEAVY_TOOLING_SUITES, WEB_CHECKOUT).missing,\n\t\t\t'listed suites that are not web tooling test files'\n\t\t).toEqual([]);\n\t});\n\n\tit('deals the suites of the supplied list in its order', async () => {"
			]
		]
	},
	'scripts/vitest-sequencer.ts': {
		sha256: '9322d32addace5958f7de5ad470f21ff2aae2ad7ff6045e6adbf718a1fb11443',
		edits: [
			{
				from: '/**\n * Root-relative paths of the slowest tooling suites',
				until: '/**\n * The 0-based shard',
				to: "export const HEAVY_TOOLING_SUITES = [\n\t'scripts/playwright-selection.test.ts',\n\t'scripts/third-party-licenses/kit-build.test.ts'\n];\n\n"
			}
		]
	},
	'vite.config.ts': {
		sha256: '8e84f23ef630c4da6722bf6f89385ad488c55014f14991be6fd6f4085a01b217',
		edits: [
			[
				"import * as path from 'node:path';\n",
				"import { createRequire } from 'node:module';\nimport * as path from 'node:path';\n"
			],
			[
				"normalizePath(path.join(import.meta.dirname, 'src/lib/dev/features.ts'))",
				"normalizePath(createRequire(import.meta.url).resolve('@repo/backend/shared/dev/features.ts'))"
			],
			[
				"fs.readFileSync(path.join(cwd, 'src/app.html'), 'utf8')",
				"fs.readFileSync(path.join(import.meta.dirname, 'src/app.html'), 'utf8')"
			],
			["convexDir: 'src/lib/convex'", "convexDir: '../../packages/backend/convex'"],
			[
				'import { sharedTestSettings, toolingTestSettings } from',
				'import {\n\tjsdomAnimationFrameSetup,\n\tsharedTestSettings,\n\ttoolingTestSettings\n} from'
			],
			[
				"setupFiles: ['./src/test/jsdom-animation-frame.ts'],",
				'setupFiles: [jsdomAnimationFrameSetup],'
			],
			[
				'const licenses = thirdPartyLicenses();',
				"const licenses = thirdPartyLicenses({\n\trepositoryStylePackages: [\n\t\t{\n\t\t\tname: '@repo/ui',\n\t\t\tdirectory: path.dirname(createRequire(import.meta.url).resolve('@repo/ui/tokens.css'))\n\t\t}\n\t]\n});"
			]
		]
	}
};

export const READ_EXPORTS: readonly ReadExport[] = [
	{ owner: 'backend', path: 'packages/backend/.env-convex.schema', suite: false },
	{ owner: 'backend', path: 'packages/backend/package.json', suite: true },
	{
		owner: 'backend',
		path: 'packages/backend/confect/__goldens__/http-responses.json',
		suite: true
	},
	{ owner: 'backend', path: 'packages/backend/confect/http.ts', suite: true },
	{ owner: 'backend', path: 'packages/backend/confect/storage.impl.ts', suite: true },
	{ owner: 'backend', path: 'packages/backend/convex/convex.config.ts', suite: true },
	{ owner: 'product-config', path: 'packages/product-config/package.json', suite: true },
	{ owner: 'product-config', path: 'packages/product-config/scripts/sync-locales.ts', suite: true },
	{ owner: 'ui', path: 'packages/ui/package.json', suite: true },
	{ owner: 'emails', path: 'packages/emails/package.json', suite: true, readers: ['web'] },
	{ owner: 'tooling', path: 'packages/tooling/package.json', suite: true, readers: ['web'] }
];
