import type { Edit } from './replacements.ts';
import type { ReadExport } from './run.ts';

export interface PathLiteralEdits {
	readonly sha256: string;
	readonly edits: readonly Edit[];
}

export const PATH_LITERAL_EDITS: Readonly<Record<string, PathLiteralEdits>> = {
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
	'e2e/forgot-reset-password.spec.ts': {
		sha256: 'd2b3b92586c7e7207f54b99dec6b13ed867181735c5ecc8cd395f003086a2fcb',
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
		sha256: '69ce1eef7c3a2aba5f80de02103d53331e6517285e043d7bc488326162959bd0',
		edits: [
			{ all: "'src/lib/config/victim.ts'", to: "'shared/victim.ts'" },
			["from '../../../../packages/fields/index';", "from '../../packages/fields/index';"],
			{ all: 'src/lib/confect', to: 'confect' }
		]
	},
	'scripts/confect-codegen.ts': {
		sha256: 'cbc01dd0c2efbf8c40e6fa17913c2bb5690a3475d06d7837a400d521a9f16eb0',
		edits: [
			["export const CONFECT_DIR = 'src/lib/confect';", "export const CONFECT_DIR = 'confect';"],
			[
				"export const CONVEX_DIR = 'src/lib/convex';",
				"export const CONVEX_DIR = 'convex';\nexport const SOURCE_DIRECTORIES = [CONFECT_DIR, CONVEX_DIR, 'convex-components', 'shared'];\nexport const sourceDirectories = (root: string): string[] =>\n\tSOURCE_DIRECTORIES.filter((directory) => existsSync(path.join(root, directory)));"
			],
			[
				"return !file.startsWith('src/') && file !== NODE_MODULES",
				'return (\n\t\t!SOURCE_DIRECTORIES.some((directory) => file.startsWith(`${directory}/`)) &&\n\t\tfile !== NODE_MODULES'
			],
			[
				'&& !file.startsWith(`${NODE_MODULES}/`);\n}',
				'&&\n\t\t!file.startsWith(`${NODE_MODULES}/`)\n\t);\n}'
			],
			[
				"\t\tcpSync(path.join(root, 'src'), path.join(scratch, 'src'), {\n\t\t\trecursive: true,\n\t\t\tverbatimSymlinks: true,\n\t\t\tfilter: (source) => source !== generated\n\t\t});\n",
				'\t\tfor (const directory of sourceDirectories(root)) {\n\t\t\tcpSync(path.join(root, directory), path.join(scratch, directory), {\n\t\t\t\trecursive: true,\n\t\t\t\tverbatimSymlinks: true,\n\t\t\t\tfilter: (source) => source !== generated\n\t\t\t});\n\t\t}\n\t\trebaseConfig(root, scratch);\n'
			],
			[
				'export function prepareScratch(root: string): string {',
				"function rebaseConfig(root: string, scratch: string): void {\n\tconst file = path.join(scratch, 'tsconfig.json');\n\tif (!existsSync(file)) return;\n\tconst config = JSON.parse(readFileSync(file, 'utf8')) as { extends?: string | string[] };\n\tif (config.extends === undefined) return;\n\tconst rebase = (base: string) => (base.startsWith('.') ? path.resolve(root, base) : base);\n\tconfig.extends = Array.isArray(config.extends)\n\t\t? config.extends.map(rebase)\n\t\t: rebase(config.extends);\n\twriteFileSync(file, JSON.stringify(config));\n}\n\nexport function prepareScratch(root: string): string {"
			]
		]
	},
	'scripts/confect-dev.test.ts': {
		sha256: '0f6a156f5beed26dd180153ae79c2730e8d091a84665681dd04b5afc91395972',
		edits: [
			["['src/lib/dev/features.ts', 'source'],", "['shared/dev/features.ts', 'source'],"],
			["['src/routes/+page.svelte', 'source'],", "['shared/dev/notice.ts', 'source'],"],
			{ all: 'src/lib/confect', to: 'confect' },
			{ all: 'src/lib/convex', to: 'convex' }
		]
	},
	'scripts/confect-dev.ts': {
		sha256: '62f73815b2aca757554f59d3d465a5027976d9693ecfe5a385b62c25e3ed334f',
		edits: [
			[
				'\tCONVEX_DIR,\n\tregenerate,',
				'\tCONVEX_DIR,\n\tregenerate,\n\tSOURCE_DIRECTORIES,\n\tsourceDirectories,'
			],
			[
				'const STARTUP_DEADLINE_MS = 300_000;',
				"const BACKEND_ROOT = path.resolve(import.meta.dirname, '..');\nconst STARTUP_DEADLINE_MS = 300_000;"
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
				"\tconst source = watch(path.join(root, 'src'), { recursive: true }, (_event, filename) => {\n\t\tif (filename === null) handlers.onSource();\n\t\telse dispatch(`src/${filename.toString().split(path.sep).join('/')}`);\n\t});\n",
				"\tconst sources = sourceDirectories(root).map((directory) =>\n\t\twatch(path.join(root, directory), { recursive: true }, (_event, filename) => {\n\t\t\tif (filename === null) handlers.onSource();\n\t\t\telse dispatch(`${directory}/${filename.toString().split(path.sep).join('/')}`);\n\t\t})\n\t);\n"
			],
			[
				'\t\t\tsource.close();\n\t\t\ttop.close();',
				'\t\t\tfor (const watcher of sources) watcher.close();\n\t\t\ttop.close();'
			],
			{ all: '\troot = process.cwd()\n', to: '\troot = BACKEND_ROOT\n' },
			[
				"\tconst statusFile = path.join(root, '.convex', files.status);\n\tconst urlFile = path.join(root, '.convex', files.backendUrl);\n",
				"\tconst statusFile = path.join(process.cwd(), '.convex', files.status);\n\tconst urlFile = path.join(process.cwd(), '.convex', files.backendUrl);\n"
			]
		]
	},
	'scripts/confect-parity.test.ts': {
		sha256: '1fb34f6d98d979183ca05c23237060f8b81a4fb63d1e9420f68b33ddad1e9898',
		edits: [["'src/lib/confect/_generated/components.ts'", "'confect/_generated/components.ts'"]]
	},
	'scripts/dev-cloud.test.ts': {
		sha256: 'fb12cd1740a719765403dea10d0d50144f0d922ad5049ae5afd54b9c30f336cd',
		edits: [
			[
				"import path from 'node:path';\n",
				"import path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"
			],
			[
				"readFileSync(path.join(process.cwd(), 'scripts/windows-job-runner.ps1'), 'utf8')",
				"readFileSync(fileURLToPath(import.meta.resolve('@repo/tooling/src/windows-job-runner.ps1')), 'utf8')"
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
				"const packageRoot = (manifest: string) => path.dirname(fileURLToPath(manifest));\nconst BACKEND_ROOT = packageRoot(import.meta.resolve('@repo/backend/testing/package.json'));\nconst CONVEX_ROOTS = ['convex', 'confect'].map((dir) => path.join(BACKEND_ROOT, dir));\nconst SCAN_ROOTS = [\n\tSCAN_ROOT,\n\tpath.join(packageRoot(import.meta.resolve('@repo/ui/testing/package.json')), 'src'),\n\tpath.join(packageRoot(import.meta.resolve('@repo/product-config/testing/package.json')), 'src/config'),\n\t...['confect', 'convex', 'convex-components', 'shared'].map((dir) => path.join(BACKEND_ROOT, dir))\n];\n"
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
				"const packageRoot = (manifest: string) => path.dirname(fileURLToPath(manifest));\nconst BACKEND_ROOT = packageRoot(import.meta.resolve('@repo/backend/testing/package.json'));\nconst CONVEX_ROOTS = ['convex', 'confect'].map((dir) => path.join(BACKEND_ROOT, dir));\nconst SCAN_ROOTS = [\n\tSCAN_ROOT,\n\tpath.join(packageRoot(import.meta.resolve('@repo/ui/testing/package.json')), 'src'),\n\tpath.join(packageRoot(import.meta.resolve('@repo/product-config/testing/package.json')), 'src/config'),\n\t...['confect', 'convex', 'convex-components', 'shared'].map((dir) => path.join(BACKEND_ROOT, dir))\n];\n"
			],
			[
				'for (const file of walk(SCAN_ROOT)) {',
				'for (const file of SCAN_ROOTS.flatMap((root) => walk(root))) {'
			]
		]
	},
	'scripts/lighthouse-budget.test.ts': {
		sha256: '99438edf576acaa85579fe20932db90b6a839839ed8f19b57bf70a1891619950',
		edits: [
			[
				"\t\t\t\t'e2e/landing.spec.ts',\n\t\t\t\t'scripts/lighthouse-budget.test.ts',\n",
				"\t\t\t\t'apps/web/e2e/landing.spec.ts',\n\t\t\t\t'apps/web/scripts/lighthouse-budget.test.ts',\n"
			],
			[
				"\t\t\t'src/routes/layout.css',\n\t\t\t'src/lib/content/about.md',\n\t\t\t'src/lib/foo.test.ts',\n\t\t\t'src/lib/convex/users.spec.ts',\n\t\t\t'src/lib/test-fixtures/card.json',\n",
				"\t\t\t'apps/web/src/routes/layout.css',\n\t\t\t'apps/web/src/lib/content/about.md',\n\t\t\t'apps/web/src/lib/foo.test.ts',\n\t\t\t'packages/backend/convex/users.spec.ts',\n\t\t\t'apps/web/src/lib/test-fixtures/card.json',\n"
			],
			[
				"\t\t\t'scripts/lighthouse-budget.ts',\n\t\t\t'lighthouse-budget.json',\n",
				"\t\t\t'apps/web/scripts/lighthouse-budget.ts',\n\t\t\t'apps/web/lighthouse-budget.json',\n"
			]
		]
	},
	'scripts/lighthouse-budget.ts': {
		sha256: '2409617ddbef82f269d91ae829b5ba35a539dab679b10c4e76cc1eaf96416ebc',
		edits: [
			[
				'const LANDING_INDEPENDENT = [\n\t/^docs\\//,\n\t/^(?!src\\/).*\\.md$/,\n\t/^e2e\\//,\n\t/^(?!src\\/).*\\.(?:test|spec)\\.ts$/,\n\t/^(?!src\\/)(?:.*\\/)?test-fixtures\\//,\n',
				"const SOURCES =\n\t'(?:apps/web/src|packages/backend/(?:confect|convex|convex-components|shared)|packages/(?:emails|product-config|ui)/src)/';\nconst LANDING_INDEPENDENT = [\n\t/^docs\\//,\n\tnew RegExp(`^(?!${SOURCES}).*\\\\.md$`),\n\t/^apps\\/web\\/e2e\\//,\n\tnew RegExp(`^(?!${SOURCES}).*\\\\.(?:test|spec)\\\\.ts$`),\n\tnew RegExp(`^(?!${SOURCES})(?:.*\\\\/)?test-fixtures\\\\/`),\n"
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
	'scripts/upstream-report-scope.ts': {
		sha256: '9d8ea3f24342259e68b5c552c59b6ba5a278e164127e67fe0a7d45e66373021a',
		edits: [["\t'scripts/vitest-settings.ts',\n", "\t'packages/tooling/src/vitest-settings.ts',\n"]]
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
	'scripts/workflow-artifacts.test.ts': {
		sha256: 'b22c6cd8550ae4541a290ab5f644d1acd5b29fed77141977eadc34519d1cd7a5',
		edits: [
			[
				"path.resolve(import.meta.dirname, '../vite.config.ts')",
				"path.resolve(import.meta.dirname, '../apps/web/vite.config.ts')"
			]
		]
	},
	'src/lib/components/LanguageSwitcher.svelte.test.ts': {
		sha256: '3d83c80ee11204a8b1c6bd2824cb3272a29876a28832c87e636b628f42d3fb35',
		edits: [
			{
				all: "vi.doUnmock('./ui/language-switcher/language-switcher.svelte');",
				to: "vi.doUnmock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');"
			}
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
	'src/lib/confect/goldens.ts': {
		sha256: '070727a749d94b8456b662524ee72d4569bbcdd661dcedc0fe62bd97a57cbe26',
		edits: [
			[
				"import { format } from 'prettier';\n",
				"import { fileURLToPath } from 'node:url';\nimport { format } from 'prettier';\n"
			],
			[
				"export const GOLDENS_DIR = 'src/lib/confect/__goldens__';",
				"export const GOLDENS_DIR = fileURLToPath(new URL('./__goldens__', import.meta.url));"
			]
		]
	},
	'src/lib/docs/catalog.test.ts': {
		sha256: 'f63a64f769a33c17da12bf6678946ed83445392e36dceb450c15ed038761abec',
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
		sha256: 'bee08318db592e42b188b9c1271ef9f26a17096f57823a3cfac293f675029f40',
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
	'src/routes/layout-contrast.test.ts': {
		sha256: '4e28e1bb09cd9f74ea933b4d2ffc551f12e83009db840b7a1793f832eb9fb39f',
		edits: [
			["import path from 'node:path';\n", "import { fileURLToPath } from 'node:url';\n"],
			[
				"readFileSync(path.resolve('src/lib/components/ui/tokens.css'), 'utf8')",
				"readFileSync(\n\tfileURLToPath(import.meta.resolve('@repo/ui/src/components/ui/tokens.css')),\n\t'utf8'\n)"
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
				"readFileSync(\n\tfileURLToPath(import.meta.resolve('@repo/ui/src/components/ui/tokens.css')),\n\t'utf8'\n)"
			]
		]
	},
	'vite.config.ts': {
		sha256: 'f4c59b3952ef6165385a9b54578ebee0db62794f3ad12ee1827a8e6891c6c08d',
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
	{ owner: 'tooling', path: 'packages/tooling/src/windows-job-runner.ps1', suite: false },
	{ owner: 'ui', path: 'packages/ui/package.json', suite: true }
];
