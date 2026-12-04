import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	aliasOf,
	readWorkspaceAliases,
	workspaceAliases,
	workspaceOf
} from './workspace-aliases.js';

const root = {
	workspaces: ['packages/*'],
	imports: { '#lib/*': './src/lib/*', '#static/*': './static/*' },
	devDependencies: { '@sveltejs/kit': '3.4.0' }
};
const ui = { imports: { '#lib/*': './src/*' } };
const plugin = { name: 'eslint-plugin' };

describe('workspaceAliases', () => {
	it('lists each member with its imports patterns before the root', () => {
		expect(workspaceAliases(root, { 'packages/ui': ui, 'packages/eslint-plugin': plugin })).toEqual(
			[
				{ directory: 'packages/ui/', aliases: { '#lib/': 'packages/ui/src/' } },
				{ directory: 'packages/eslint-plugin/', aliases: {} },
				{
					directory: '',
					aliases: { '#lib/': 'src/lib/', '#static/': 'static/', '$lib/': 'src/lib/' }
				}
			]
		);
	});

	it("gives a member file the member's alias and any other file the root's", () => {
		const workspaces = workspaceAliases(root, { 'packages/ui': ui });
		expect(workspaceOf(workspaces, 'packages/ui/src/button.ts').aliases['#lib/']).toBe(
			'packages/ui/src/'
		);
		expect(workspaceOf(workspaces, 'src/lib/utils.ts').aliases['#lib/']).toBe('src/lib/');
		expect(workspaceOf(workspaces, 'packages/uikit/index.ts').directory).toBe('');
	});

	it('gives a file of a nested member that member, whatever the order of the list', () => {
		const sub = { imports: { '#lib/*': './lib/*' } };
		for (const members of [
			{ 'packages/ui': ui, 'packages/ui/sub': sub },
			{ 'packages/ui/sub': sub, 'packages/ui': ui }
		]) {
			const workspaces = workspaceAliases(root, members);
			expect(workspaceOf(workspaces, 'packages/ui/sub/example.ts').aliases['#lib/']).toBe(
				'packages/ui/sub/lib/'
			);
			expect(workspaceOf(workspaces, 'packages/ui/src/button.ts').aliases['#lib/']).toBe(
				'packages/ui/src/'
			);
		}
	});

	it('resolves a specifier through the longest pattern that names it', () => {
		for (const imports of [
			{ '#lib/*': './src/lib/*', '#lib/confect/*': './src/lib/components/ui/*' },
			{ '#lib/confect/*': './src/lib/components/ui/*', '#lib/*': './src/lib/*' }
		]) {
			const [{ aliases }] = workspaceAliases({ imports }, {});
			expect(aliasOf(aliases, '#lib/confect/dialog/index.ts')).toEqual({
				base: 'src/lib/components/ui/',
				authored: 'dialog/index.ts'
			});
			expect(aliasOf(aliases, '#lib/utils.ts')).toEqual({ base: 'src/lib/', authored: 'utils.ts' });
			expect(aliasOf(aliases, './utils.ts')).toBeUndefined();
		}
	});

	it('adds $lib/ for a SvelteKit dependency and keeps only directory patterns', () => {
		const web = {
			imports: {
				'#server/*': { node: './server/*' },
				'#locale/*': './locales/*.json',
				'#blocks/*': './src/blocks/*'
			},
			dependencies: { '@sveltejs/kit': '3.4.0' }
		};
		expect(workspaceAliases({}, { 'apps/web': web })[0].aliases).toEqual({
			'#blocks/': 'apps/web/src/blocks/',
			'$lib/': 'apps/web/src/lib/'
		});
	});
});

describe('readWorkspaceAliases', () => {
	it('reads the members a workspace pattern names that hold a manifest', () => {
		const repository = mkdtempSync(path.join(tmpdir(), 'workspace-aliases-'));
		try {
			const manifest = (directory: string, value: object) => {
				mkdirSync(path.join(repository, directory), { recursive: true });
				writeFileSync(path.join(repository, directory, 'package.json'), JSON.stringify(value));
			};
			manifest('', { workspaces: ['apps/*', 'tools/lint'], imports: { '#lib/*': './lib/*' } });
			manifest('apps/web', { imports: { '#lib/*': './src/lib/*' } });
			manifest('tools/lint', {});
			mkdirSync(path.join(repository, 'apps/drafts'));
			writeFileSync(path.join(repository, 'apps/README.md'), '');

			expect(readWorkspaceAliases(repository)).toEqual([
				{ directory: 'apps/web/', aliases: { '#lib/': 'apps/web/src/lib/' } },
				{ directory: 'tools/lint/', aliases: {} },
				{ directory: '', aliases: { '#lib/': 'lib/' } }
			]);
		} finally {
			rmSync(repository, { recursive: true, force: true });
		}
	});

	it('reads a root manifest without workspaces as the one entry', () => {
		const repository = mkdtempSync(path.join(tmpdir(), 'workspace-aliases-'));
		try {
			writeFileSync(
				path.join(repository, 'package.json'),
				JSON.stringify({ imports: { '#lib/*': './src/lib/*' } })
			);

			expect(readWorkspaceAliases(repository)).toEqual([
				{ directory: '', aliases: { '#lib/': 'src/lib/' } }
			]);
		} finally {
			rmSync(repository, { recursive: true, force: true });
		}
	});
});
