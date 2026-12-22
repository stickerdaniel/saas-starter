import path from 'node:path';
import { ESLint, Linter } from 'eslint';
import globals from 'globals';
import { describe, expect, it } from 'vitest';
import { parser } from 'typescript-eslint';
import rule from './no-source-text-read.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');

/** Lints `code` as the test file at `testFile`, relative to the repository root. */
function reports(code: string, testFile = 'apps/web/src/lib/example.test.ts') {
	const linter = new Linter({ cwd: repoRoot });
	return linter
		.verify(
			code,
			[
				{
					files: ['**/*.ts'],
					// The repository config declares these, which binds `URL` and `__dirname` in scope.
					languageOptions: { parser, globals: { ...globals.browser, ...globals.node } },
					plugins: { local: { rules: { 'no-source-text-read': rule } } },
					rules: {
						'local/no-source-text-read': [
							'error',
							{
								roots: [
									'apps/web/scripts',
									'apps/web/src',
									'packages/backend/confect',
									'packages/backend/convex',
									'packages/backend/convex-components',
									'packages/backend/scripts',
									'packages/backend/shared',
									'packages/emails/scripts',
									'packages/emails/src',
									'packages/product-config/src',
									'packages/tooling/src',
									'packages/ui/src',
									'scripts'
								],
								contracts: [
									'scripts/x.contract.test.ts',
									'apps/web/src/lib/feature/__tests__/inventory.contract.test.ts'
								],
								helpers: [
									{
										module: 'apps/web/src/lib/test-utils/source-scanner.ts',
										names: ['readSources']
									}
								]
							}
						]
					}
				}
			],
			{ filename: path.join(repoRoot, testFile) }
		)
		.map(({ line, messageId, message }) => ({ line, messageId, message }));
}

const fsImport = "import { readFileSync } from 'node:fs';\n";

describe('no-source-text-read', () => {
	it('reports a literal path read and names the file in the message', () => {
		expect(
			reports(`${fsImport}const source = readFileSync('packages/backend/convex/users.ts', 'utf8');`)
		).toEqual([
			{
				line: 2,
				messageId: 'sourceTextRead',
				message:
					"Import the module behind `packages/backend/convex/users.ts` and test its behaviour; a test that reads production source as text passes while behaviour breaks. The one exemption is a two-sided contract that reads both producer and consumer, rejects a planted corruption, and is listed in this rule's `contracts` option in `eslint.config.js`; a human approves each new entry."
			}
		]);
	});

	it.each([
		[
			'a same-file arrow wrapper',
			`${fsImport}const read = (p: string) => readFileSync(p, 'utf8');\nread('packages/backend/convex/users.ts');`
		],
		[
			'a function wrapper that joins its parameter to a root',
			`${fsImport}import path from 'node:path';\nconst ROOT = path.resolve(import.meta.dirname, '../../../..');\nfunction read(relative: string) {\n\treturn readFileSync(path.join(ROOT, relative), 'utf8');\n}\nread('apps/web/src/hooks.server.ts');`
		],
		[
			'a template literal of constants',
			`${fsImport}const ROOT = 'apps/web/src/lib';\nconst FILE = 'convex/users.ts';\nreadFileSync(\`\${ROOT}/\${FILE}\`);`
		],
		['Bun.file', `Bun.file('apps/web/src/hooks.server.ts');`],
		[
			'the fs namespace',
			`import * as fs from 'node:fs';\nfs.readFileSync('apps/web/src/hooks.server.ts');`
		],
		[
			'fs.promises.readFile',
			`import fs from 'node:fs';\nawait fs.promises.readFile('apps/web/src/hooks.server.ts', 'utf8');`
		],
		[
			'readFile from fs/promises',
			`import { readFile } from 'node:fs/promises';\nawait readFile('apps/web/src/routes/+layout.svelte', 'utf8');`
		],
		[
			'path.resolve from the working directory',
			`import * as fs from 'node:fs';\nimport * as path from 'node:path';\nfs.readFileSync(path.resolve('apps/web/src/lib/server/cache-control.ts'), 'utf-8');`
		],
		[
			'__dirname as a base',
			`${fsImport}import { join } from 'node:path';\nreadFileSync(join(__dirname, '../hooks.server.ts'), 'utf8');`
		],
		[
			'process.cwd() as a base',
			`${fsImport}import { join } from 'node:path';\nreadFileSync(join(process.cwd(), 'scripts/static-checks.ts'), 'utf8');`
		],
		[
			'a raw import.meta.glob',
			`import.meta.glob('../convex/*.ts', { query: '?raw', import: 'default' });`
		],
		['a legacy raw import.meta.glob', `import.meta.glob('/src/lib/server/*.ts', { as: 'raw' });`],
		[
			'a raw import.meta.glob with a brace extension',
			`import.meta.glob('/src/**/*.{ts,svelte}', { query: '?raw' });`
		],
		[
			'a raw glob whose second brace alternative alone is code',
			`import.meta.glob('/src/**/*.{css,ts}', { query: '?raw' });`
		],
		[
			'a raw glob under a literal brace group named like a test directory',
			`import.meta.glob('/src/{__tests__}/*.{css,ts}', { query: '?raw' });`
		]
	])('reports a read through %s', (_kind, code) => {
		expect(reports(code).map(({ messageId }) => messageId)).toEqual(['sourceTextRead']);
	});

	it.each([
		[
			'a type assertion on the path',
			`${fsImport}readFileSync(<string>'apps/web/src/hooks.server.ts', 'utf8');`
		],
		['a non-null reader', `${fsImport}readFileSync!('apps/web/src/hooks.server.ts', 'utf8');`],
		[
			'a non-null module owner',
			`import * as fs from 'node:fs';\nfs!.readFileSync('apps/web/src/hooks.server.ts', 'utf8');`
		],
		[
			'an asserted module owner',
			`import * as fs from 'node:fs';\n(fs as typeof fs).readFileSync('apps/web/src/hooks.server.ts', 'utf8');`
		],
		[
			'a wrapper whose initializer is wrapped in satisfies',
			`${fsImport}const read = ((p: string) => readFileSync(p, 'utf8')) satisfies (p: string) => string;\nread('apps/web/src/hooks.server.ts');`
		],
		[
			'an instantiated wrapper',
			`${fsImport}const read = <T extends string>(p: T) => readFileSync(p, 'utf8');\n(read<string>)('apps/web/src/hooks.server.ts');`
		]
	])('reports %s', (_kind, code) => {
		expect(reports(code)).toEqual([
			expect.objectContaining({ line: code.split('\n').length, messageId: 'sourceTextRead' })
		]);
	});

	it.each([
		[
			'21 repeated brace groups',
			`import.meta.glob('/src/${'{a,b}'.repeat(21)}.ts', { query: '?raw' });`
		],
		[
			'11000 nested brace groups',
			`import.meta.glob('/src/${'{a,'.repeat(11_000)}b${'}'.repeat(11_000)}.ts', { query: '?raw' });`
		],
		[
			'a literal brace group of 500000 characters',
			`import.meta.glob('/src/{${'a'.repeat(500_000)}}.ts', { query: '?raw' });`
		]
	])('reports a raw glob of %s once, by its unexpanded pattern', (_kind, code) => {
		const pattern = code.slice("import.meta.glob('/src/".length);
		const found = reports(code);
		expect(found.map(({ messageId }) => messageId)).toEqual(['sourceTextRead']);
		expect(found[0]?.message.split('`')[1]?.slice(0, 40)).toBe(
			`apps/web/src/${pattern}`.slice(0, 40)
		);
	});

	it('reports 200 raw globs of 200000 characters without expanding their 10 brace groups', () => {
		const declaration = `const pattern = '/src/${'{a,b}'.repeat(10)}${'c'.repeat(200_000)}.ts';\n`;
		const globs = "import.meta.glob(pattern, { query: '?raw' });\n".repeat(200);
		expect(reports(declaration + globs).map(({ messageId }) => messageId)).toEqual(
			Array.from({ length: 200 }, () => 'sourceTextRead')
		);
	});

	it.each([
		[1024, 'apps/web/src/a'],
		[1025, 'apps/web/src/{a,b}']
	])('names what a raw glob of %i characters reads as a path starting with %s', (length, start) => {
		const pattern = `src/{a,b}${'c'.repeat(length - 'src/{a,b}.ts'.length)}.ts`;
		const [report] = reports(`import.meta.glob('/${pattern}', { query: '?raw' });`);
		expect(pattern).toHaveLength(length);
		expect(report?.message.split('`')[1]?.slice(0, start.length + 1)).toBe(`${start}c`);
	});

	it.each([
		['{src,docs}/example.test.ts', './foo.ts', []],
		[
			'apps/web/src/{__tests__,lib}/example.test.ts',
			'./foo.ts',
			['apps/web/src/{__tests__,lib}/foo.ts']
		],
		[
			'apps/web/src/{__tests__,lib}/example.test.ts',
			'./*.{css,ts}',
			['apps/web/src/{__tests__,lib}/*.ts']
		],
		['apps/web/src/{a,b}/c/example.test.ts', '../{d,e}.ts', ['apps/web/src/{a,b}/d.ts']]
	])('keeps the brace directory of %s literal for the raw glob %s', (testFile, glob, targets) => {
		const code = `import.meta.glob('${glob}', { query: '?raw' });`;
		expect(reports(code, testFile).map(({ message }) => message.split('`')[1])).toEqual(targets);
	});

	it('reports the call to a wrapper on the line of the call', () => {
		const code = `${fsImport}const read = (p: string) => readFileSync(p, 'utf8');\n\nread('packages/backend/convex/users.ts');`;
		expect(reports(code).map(({ line }) => line)).toEqual([4]);
	});

	it.each([
		['new URL', `readFileSync(new URL('../src/hooks.server.ts', import.meta.url), 'utf8');`],
		[
			'fileURLToPath of new URL',
			`import { fileURLToPath } from 'node:url';\nreadFileSync(fileURLToPath(new URL('../src/hooks.server.ts', import.meta.url)), 'utf8');`
		]
	])('resolves %s against the test file', (_kind, code) => {
		expect(
			reports(`${fsImport}${code}`, 'apps/web/scripts/x.test.ts').map(({ messageId }) => messageId)
		).toEqual(['sourceTextRead']);
		// The same URL from one directory deeper points outside the roots.
		expect(reports(`${fsImport}${code}`, 'eslint/rules/x.test.ts')).toEqual([]);
	});

	it('resolves a ?raw import against the test file', () => {
		expect(
			reports(`import source from '../hooks.server.ts?raw';`, 'apps/web/src/lib/x.test.ts')
		).toEqual([expect.objectContaining({ line: 1, messageId: 'sourceTextRead' })]);
	});

	it.each([
		['a $lib ?raw import', `import source from '$lib/convex/users.ts?raw';`],
		['a #lib ?raw import', `import source from '#lib/convex/users.ts?raw';`],
		[
			'a dynamic $lib ?raw import',
			`const { default: source } = await import('$lib/convex/users.ts?raw');`
		],
		[
			'a $lib raw glob',
			`import.meta.glob('$lib/convex/*.ts', { query: '?raw', import: 'default' });`
		]
	])('resolves %s through the alias', (_kind, code) => {
		expect(reports(code).map(({ messageId }) => messageId)).toEqual(['sourceTextRead']);
	});

	it('resolves a rooted raw glob against the workspace of the test file', () => {
		expect(
			reports(
				`import.meta.glob('/src/rules/*.js', { query: '?raw' });`,
				'packages/eslint-plugin/src/rules.test.ts'
			)
		).toEqual([]);
	});

	it.each([
		[
			'destructuring',
			`const { readFileSync } = await import('node:fs');\nreadFileSync('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'a module binding',
			`const fs = await import('node:fs');\nfs.readFileSync('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'an awaited module',
			`(await import('node:fs/promises')).readFile('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'a then callback',
			`import('node:fs').then(({ readFileSync }) => readFileSync('packages/backend/convex/users.ts', 'utf8'));`
		],
		[
			'the default of an awaited module',
			`const fs = (await import('node:fs')).default;\nfs.readFileSync('packages/backend/convex/users.ts', 'utf8');`
		]
	])('reports a dynamic node:fs import read through %s', (_kind, code) => {
		expect(reports(code).map(({ messageId }) => messageId)).toEqual(['sourceTextRead']);
		expect(reports(code.replace('packages/backend/convex/users.ts', 'package.json'))).toEqual([]);
	});

	it.each([
		[
			'destructuring from a namespace import',
			`import * as fs from 'node:fs';\nconst { readFileSync } = fs;\nreadFileSync('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'a const bound to a namespace member',
			`import * as fs from 'node:fs';\nconst read = fs.readFileSync;\nread('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'a const bound to Bun.file',
			`const read = Bun.file;\nawait read('packages/backend/convex/users.ts').text();`
		],
		[
			'a const bound to Bun',
			`const B = Bun;\nawait B.file('packages/backend/convex/users.ts').text();`
		],
		[
			'an alias of an alias',
			`import { readFileSync } from 'node:fs';\nconst read = readFileSync;\nconst load = read;\nload('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'promises destructured from a namespace import',
			`import * as fs from 'node:fs';\nconst { promises } = fs;\nawait promises.readFile('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'nested destructuring from a namespace import',
			`import * as fs from 'node:fs';\nconst { promises: { readFile } } = fs;\nawait readFile('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'nested destructuring from a default import',
			`import fs from 'node:fs';\nconst { promises: { readFile: read } } = fs;\nawait read('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'nested destructuring of an awaited import',
			`const { promises: { readFile } } = await import('node:fs');\nawait readFile('packages/backend/convex/users.ts', 'utf8');`
		],
		[
			'nested destructuring in a then callback',
			`import('node:fs').then(({ promises: { readFile } }) => readFile('packages/backend/convex/users.ts', 'utf8'));`
		]
	])('reports a reader reached through %s', (_kind, code) => {
		expect(reports(code).map(({ messageId }) => messageId)).toEqual(['sourceTextRead']);
		expect(reports(code.replace('packages/backend/convex/users.ts', 'package.json'))).toEqual([]);
	});

	it('skips exactly the files the contracts option lists', () => {
		const code = `${fsImport}readFileSync('packages/backend/convex/users.ts', 'utf8');`;
		expect(reports(code, 'scripts/x.contract.test.ts')).toEqual([]);
		expect(reports(code, 'scripts/y.contract.test.ts')).toEqual([
			expect.objectContaining({ line: 2, messageId: 'sourceTextRead' })
		]);
	});

	describe('a helper that returns source text', () => {
		const helperTest = 'apps/web/src/lib/feature/__tests__/inventory.test.ts';
		const assertion = `\nconst rows = readSources();\nexpect(rows[0].text).toContain('requireAdmin');`;

		it.each([
			[
				'a relative import',
				`import { readSources } from '../../test-utils/source-scanner';${assertion}`
			],
			[
				'an aliased import with its extension',
				`import { readSources } from '#lib/test-utils/source-scanner.ts';${assertion}`
			],
			[
				'a renamed import',
				`import { readSources as sources } from '$lib/test-utils/source-scanner';\nexpect(sources()[0].text).toContain('requireAdmin');`
			]
		])('reports %s in an ordinary test', (_kind, code) => {
			expect(reports(code, helperTest)).toEqual([
				expect.objectContaining({
					line: 1,
					messageId: 'sourceTextHelper',
					message: expect.stringContaining('`readSources`')
				})
			]);
		});

		it('reports a call through a namespace import', () => {
			const code = `import * as scanner from '../../test-utils/source-scanner';\nexpect(scanner.readSources()[0].text).toContain('requireAdmin');`;
			expect(reports(code, helperTest)).toEqual([
				expect.objectContaining({ line: 2, messageId: 'sourceTextHelper' })
			]);
		});

		it.each([
			[
				'destructuring from a namespace import',
				`import * as scan from '../../test-utils/source-scanner';\nconst { readSources } = scan;\nexpect(readSources()[0].text).toContain('requireAdmin');`,
				2
			],
			[
				'a member of a dynamic import',
				`const scan = await import('../../test-utils/source-scanner');\nexpect(scan.readSources()[0].text).toContain('requireAdmin');`,
				2
			],
			[
				'destructuring from a dynamic import',
				`const { readSources } = await import('#lib/test-utils/source-scanner.ts');\nexpect(readSources()[0].text).toContain('requireAdmin');`,
				1
			],
			[
				'a member of an awaited dynamic import',
				`expect((await import('$lib/test-utils/source-scanner')).readSources()[0].text).toContain('requireAdmin');`,
				1
			],
			[
				'a dynamic import handed to then',
				`import('../../test-utils/source-scanner').then(({ readSources }) => readSources());`,
				1
			],
			[
				'a namespace the rule cannot follow',
				`import * as scan from '../../test-utils/source-scanner';\ninspect(scan);`,
				2
			]
		])('reports %s', (_kind, code, line) => {
			expect(reports(code, helperTest)).toEqual([
				expect.objectContaining({ line, messageId: 'sourceTextHelper' })
			]);
		});

		it.each([
			[
				'a type-only import',
				`import type { readSources } from '../../test-utils/source-scanner';\ntype Read = typeof readSources;`
			],
			[
				'an inline type specifier',
				`import { type readSources } from '../../test-utils/source-scanner';\ntype Read = typeof readSources;`
			],
			[
				'a type query through a namespace import',
				`import * as scan from '../../test-utils/source-scanner';\ntype Read = typeof scan.readSources;`
			]
		])('allows %s, which emits no read', (_kind, code) => {
			expect(reports(code, helperTest)).toEqual([]);
		});

		it("allows the helper in a listed contract and the module's other exports anywhere", () => {
			const code = `import { readSources } from '../../test-utils/source-scanner';${assertion}`;
			expect(
				reports(code, 'apps/web/src/lib/feature/__tests__/inventory.contract.test.ts')
			).toEqual([]);
			expect(reports(code, 'apps/web/src/lib/feature/__tests__/other.contract.test.ts')).toEqual([
				expect.objectContaining({ line: 1, messageId: 'sourceTextHelper' })
			]);
			expect(
				reports(
					`import { scanSources } from '../../test-utils/source-scanner';\nscanSources([]);`,
					helperTest
				)
			).toEqual([]);
			expect(
				reports(
					`const { scanSources } = await import('../../test-utils/source-scanner');\nscanSources([]);`,
					helperTest
				)
			).toEqual([]);
		});
	});

	it.each([
		['a fixture directory', 'scripts/__fixtures__/static-checks/checker-harness.ts'],
		['a test file', 'packages/backend/convex/users.test.ts'],
		['a __tests__ directory', 'packages/backend/convex/aiChat/__tests__/helpers.ts'],
		['a test-fixtures directory', 'apps/web/src/lib/test-fixtures/users.ts'],
		['generated output', 'packages/product-config/src/i18n/static-translations.generated.ts'],
		['a committed bundle', 'scripts/english-policy/pr-metadata.bundle.mjs'],
		['a file outside the roots', 'eslint/rules/no-test-in-loop.js'],
		['a non-code file under a root', 'apps/web/src/app.html']
	])('allows reading %s', (_kind, target) => {
		expect(reports(`${fsImport}readFileSync('${target}', 'utf8');`)).toEqual([]);
	});

	it.each([
		[
			'a tmpdir path',
			`${fsImport}import { tmpdir } from 'node:os';\nimport { join } from 'node:path';\nreadFileSync(join(tmpdir(), 'packages/backend/convex/users.ts'), 'utf8');`
		],
		['a CLI entry handed to a spawn', `Bun.spawn(['bun', 'scripts/static-checks.ts']);`],
		['a path given to a non-reader call', `ROUTES['authored-prose']('apps/web/src/lib/x.svelte');`],
		[
			'a dynamic path',
			`${fsImport}for (const file of files) readFileSync(\`src/\${file}\`, 'utf8');`
		],
		[
			'a let binding',
			`${fsImport}let file = 'packages/backend/convex/users.ts';\nreadFileSync(file, 'utf8');`
		],
		[
			'a local readFileSync',
			`const readFileSync = (p: string) => p;\nreadFileSync('packages/backend/convex/users.ts');`
		],
		[
			'a readFile destructured from an object that is not node:fs',
			`const { promises: { readFile } } = { promises: { readFile: (p: string) => p } };\nreadFile('packages/backend/convex/users.ts');`
		],
		[
			'a nested reader whose parameter shadows the wrapper parameter',
			`${fsImport}const read = (p: string) => {\n\tconst inner = (p: string) => readFileSync(p, 'utf8');\n\treturn inner('package.json');\n};\nread('apps/web/src/hooks.server.ts');`
		],
		[
			'a path under a fixture context cwd',
			`${fsImport}import { join } from 'node:path';\nconst load = (context: { cwd: string }) => readFileSync(join(context.cwd, 'apps/web/src/hooks.server.ts'), 'utf8');\nload({ cwd: '/tmp/fixture' });`
		],
		[
			'a raw glob whose brace alternatives are not code',
			`import.meta.glob('/src/**/*.{css,html}', { query: '?raw' });`
		],
		[
			'a raw glob under a literal brace group named like a root',
			`import.meta.glob('/{src}/module.ts', { query: '?raw' });`
		],
		[
			'a raw glob whose brace alternative is a literal group named like a root',
			`import.meta.glob('/{public,{src}}/module.ts', { query: '?raw' });`
		],
		[
			'a raw glob with brace alternatives inside literal braces',
			`import.meta.glob('/{{src,scripts}}/module.ts', { query: '?raw' });`
		],
		[
			'a raw glob whose code alternative ends in a slash',
			`import.meta.glob('/src/lib/{users.ts/,users.css}', { query: '?raw' });`
		],
		[
			'a wrapper that ignores its parameter for the path',
			`${fsImport}const read = (label: string) => readFileSync('package.json', 'utf8') + label;\nread('packages/backend/convex/users.ts');`
		]
	])('allows %s', (_kind, code) => {
		expect(reports(code)).toEqual([]);
	});
});

// The repository config decides which test files the rule reaches.
describe('no-source-text-read repository coverage', () => {
	const eslint = new ESLint();
	const source = `import { readFileSync } from 'node:fs';\nexport const text = readFileSync('packages/backend/convex/users.ts', 'utf8');\n`;

	async function ruleMessages(filePath: string) {
		const [result] = await eslint.lintText(source, { filePath });
		expect(result.messages.filter((message) => message.fatal)).toEqual([]);
		return result.messages.filter((message) => message.ruleId === 'local/no-source-text-read');
	}

	it.each([
		'packages/backend/convex/example.test.ts',
		'apps/web/src/routes/example.svelte.test.ts',
		'apps/web/e2e/example.spec.ts',
		'scripts/example.test.mts',
		'scripts/example.spec.cts',
		'packages/backend/convex/example.contract.test.ts',
		'apps/web/src/lib/components/example.contract.dom.svelte.test.ts'
	])(
		'reaches %s',
		async (filePath) => {
			const messages = await ruleMessages(filePath);
			expect(messages).toHaveLength(1);
			expect(messages[0].severity).toBe(2);
		},
		60_000
	);

	it.each([
		'apps/web/scripts/avatar-inline-route.contract.test.ts',
		'packages/backend/convex/example.ts'
	])(
		'leaves %s alone',
		async (filePath) => {
			expect(await ruleMessages(filePath)).toEqual([]);
		},
		60_000
	);
});
