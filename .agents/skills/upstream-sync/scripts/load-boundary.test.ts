import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	cpSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { E11_PREREQUISITE } from './load-boundary';

vi.setConfig({ testTimeout: 60_000 });

const SKILL = resolve(import.meta.dirname, '..');
const CHECKOUT = resolve(SKILL, '../../..');
const ENTRY = '.agents/skills/upstream-sync/scripts/apply-layout.ts';
const LIBRARY = '.agents/skills/upstream-sync/scripts/layout-mapper.ts';
const READER_PACKAGES = ['postcss', 'postcss-value-parser', 'svelte', 'typescript'] as const;

const fixtures: string[] = [];
afterEach(() => {
	for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

const installed = (name: string) => realpathSync(join(CHECKOUT, 'node_modules', name));

function postcssWithoutNanoid(destination: string) {
	const postcss = installed('postcss');
	cpSync(postcss, destination, { recursive: true, dereference: true });
	const { dependencies } = JSON.parse(readFileSync(join(postcss, 'package.json'), 'utf8')) as {
		dependencies: Record<string, string>;
	};
	for (const name of Object.keys(dependencies).filter((name) => name !== 'nanoid')) {
		cpSync(realpathSync(join(postcss, '..', name)), join(dirname(destination), name), {
			recursive: true,
			dereference: true
		});
	}
}

interface Fork {
	readonly packages?: readonly string[];
	readonly postcss?: 'linked' | 'without nanoid';
	readonly files?: Record<string, string>;
}

function fork({ packages = READER_PACKAGES, postcss = 'linked', files = {} }: Fork): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'load-boundary-')));
	fixtures.push(root);
	cpSync(SKILL, join(root, '.agents/skills/upstream-sync'), {
		recursive: true,
		filter: (path) => !path.endsWith('.test.ts')
	});
	mkdirSync(join(root, 'node_modules'));
	for (const name of packages) {
		const destination = join(root, 'node_modules', name);
		if (name === 'postcss' && postcss === 'without nanoid') postcssWithoutNanoid(destination);
		else symlinkSync(installed(name), destination);
	}
	for (const [path, content] of Object.entries({
		'package.json': '{ "name": "fork", "private": true }\n',
		...files
	})) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	return root;
}

function digest(root: string): string {
	const hash = createHash('sha256');
	const walk = (directory: string) => {
		for (const name of readdirSync(directory).sort()) {
			const path = join(directory, name);
			if (lstatSync(path).isSymbolicLink()) hash.update(`link ${relative(root, path)}\n`);
			else if (lstatSync(path).isDirectory()) walk(path);
			else
				hash
					.update(`${relative(root, path)} `)
					.update(readFileSync(path))
					.update('\n');
		}
	};
	walk(root);
	return hash.digest('hex');
}

function mapper(root: string, ...args: string[]) {
	const before = digest(root);
	const result = spawnSync('bun', [ENTRY, ...args], { cwd: root, encoding: 'utf-8' });
	return {
		status: result.status,
		stderr: result.stderr,
		lines: result.stderr.trim().split('\n'),
		unchanged: digest(root) === before
	};
}

const extension = (body: string) => ({ '.upstream-sync.layout.ts': body });

describe('the load boundaries of the mapper command', () => {
	it.each([
		['a missing reader package', {}],
		[
			'a missing reader package that a member declares',
			{ 'packages/ui/package.json': '{ "dependencies": { "postcss-value-parser": "4.2.0" } }\n' }
		]
	])('refuses %s at the library import with exit 2', (_, files) => {
		const root = fork({
			packages: READER_PACKAGES.filter((name) => name !== 'postcss-value-parser'),
			files
		});
		const result = mapper(root, '--check');
		expect(result.status).toBe(2);
		expect(result.lines).toContain('specifier: postcss-value-parser');
		expect(result.lines).toContain(`imported by: ${join(root, LIBRARY)}`);
		expect(result.lines.at(-1)).toBe(E11_PREREQUISITE);
		expect(result.unchanged).toBe(true);
	});

	it('refuses a CommonJS require below postcss at the library import with exit 2', () => {
		const root = fork({ postcss: 'without nanoid' });
		const result = mapper(root, '--check');
		expect(result.status).toBe(2);
		expect(result.lines).toContain('specifier: nanoid/non-secure');
		expect(result.lines).toContain(
			`imported by: ${join(root, 'node_modules/postcss/lib/input.js')}`
		);
		expect(result.lines.at(-1)).toBe(E11_PREREQUISITE);
		expect(result.unchanged).toBe(true);
	});

	it('refuses a CommonJS require below postcss at the extension import with exit 2', () => {
		const root = fork({
			files: extension("import 'fork-postcss';\nexport default { rules: [] };\n")
		});
		postcssWithoutNanoid(join(root, 'node_modules/fork-postcss'));
		const result = mapper(root, '--check');
		expect(result.status).toBe(2);
		expect(result.lines).toContain('specifier: nanoid/non-secure');
		expect(result.lines).toContain(
			`imported by: ${join(root, 'node_modules/fork-postcss/lib/input.js')}`
		);
		expect(result.lines.at(-1)).toBe(E11_PREREQUISITE);
		expect(result.unchanged).toBe(true);
	});

	it('refuses a package missing behind a manifest imports alias of the extension with exit 2', () => {
		const root = fork({
			files: {
				'package.json':
					'{ "name": "fork", "private": true, "imports": { "#reader": "./reader.ts" } }\n',
				'reader.ts': "import 'fork-absent';\n",
				...extension("import '#reader';\nexport default { rules: [] };\n")
			}
		});
		const result = mapper(root, '--check');
		expect(result.status).toBe(2);
		expect(result.lines).toContain('specifier: fork-absent');
		expect(result.lines).toContain(`imported by: ${join(root, 'reader.ts')}`);
		expect(result.lines.at(-1)).toBe(E11_PREREQUISITE);
		expect(result.unchanged).toBe(true);
	});

	it.each([
		['a syntax error', 'export default { rules: [ };\n', /Unexpected/],
		[
			'an evaluation exception',
			"throw Object.assign(new Error('extension failed'), { code: 'MODULE_NOT_FOUND' });\n",
			/extension failed/
		]
	])('keeps %s of the extension as its own error', (_, body, message) => {
		const root = fork({ files: extension(body) });
		const result = mapper(root, '--check');
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(message);
		expect(result.stderr).not.toContain(E11_PREREQUISITE);
		expect(result.unchanged).toBe(true);
	});

	it('adds the rules of a resolved extension to the table', () => {
		const root = fork({
			files: {
				'.gitignore': 'node_modules/\n',
				'voice/main.ts': 'export {};\n',
				...extension(
					"export default { rules: [{ from: 'voice/', to: 'apps/voice/', owner: 'voice' }], workspaces: [{ owner: 'voice', root: 'apps/voice/', name: '@product/voice', reaches: [], reachedBy: [] }] };\n"
				)
			}
		});
		spawnSync('git', ['init', '--quiet'], { cwd: root });
		spawnSync('git', ['add', '--all'], { cwd: root });
		const result = spawnSync('bun', [ENTRY, '--renames'], { cwd: root, encoding: 'utf-8' });
		expect(result.stderr).toBe('');
		expect(result.stdout.split('\n')).toContain('voice/main.ts\tapps/voice/main.ts');
		expect(result.status).toBe(0);
	});
});

describe('the distributed scripts of upstream-sync', () => {
	const scripts = readdirSync(SKILL, { recursive: true, encoding: 'utf8' })
		.filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
		.map((path) => ({
			path,
			source: ts.createSourceFile(
				path,
				readFileSync(join(SKILL, path), 'utf8'),
				ts.ScriptTarget.Latest,
				true
			)
		}));

	const dynamicImports = (source: ts.SourceFile) => {
		const found: string[] = [];
		const visit = (node: ts.Node) => {
			if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
				const [argument] = node.arguments;
				found.push(argument && ts.isStringLiteralLike(argument) ? argument.text : 'computed');
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
		return found;
	};

	it('hold one computed import, in the shared loader', () => {
		const computed = scripts.flatMap(({ path, source }) =>
			dynamicImports(source)
				.filter((specifier) => specifier === 'computed')
				.map(() => path)
		);
		expect(computed).toEqual(['scripts/load-boundary.ts']);
	});

	it.each(['SKILL.md', 'scripts/apply-layout.ts'])('publish the prerequisite in %s', (path) => {
		expect(readFileSync(join(SKILL, path), 'utf8').replace(/\n \* /g, ' ')).toContain(
			E11_PREREQUISITE
		);
	});

	it('load the library from a command entry with no static import', () => {
		const entry = scripts.find(({ path }) => path === 'scripts/apply-layout.ts')?.source;
		expect(entry?.statements.filter(ts.isImportDeclaration)).toEqual([]);
		expect(entry && dynamicImports(entry)).toEqual(['./load-boundary', './layout-mapper']);
	});
});
