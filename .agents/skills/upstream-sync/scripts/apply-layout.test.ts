import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	BASE_RULES,
	createMoveTable,
	EFFECT_LEAF_SET,
	isAllowedEdge,
	layoutOf,
	type AllowedEdge,
	type MoveRule,
	type StarterWorkspace
} from '../layout/v3';
import {
	aliasImportEntries,
	aliasMap,
	checkTotality,
	classifyTarget,
	compareCodeUnits,
	compareEdges,
	forbiddenPairs,
	loadTable,
	plannedSpecifiers,
	readImportEdges,
	selectRatchet,
	stylesheetSelections,
	trackedPaths,
	UPSTREAM_CONTEXT,
	UPSTREAM_REPOSITORY,
	type ImportEdge
} from './layout-mapper';

vi.setConfig({ testTimeout: 60_000 });

const SCRIPT = join(import.meta.dirname, 'apply-layout.ts');
const CHECKOUT = resolve(import.meta.dirname, '../../../..');
const NULL_GIT_CONFIG = process.platform === 'win32' ? 'NUL' : '/dev/null';

function childEnv(): NodeJS.ProcessEnv {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))
	);
	return {
		...env,
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_CONFIG_GLOBAL: NULL_GIT_CONFIG,
		GIT_AUTHOR_NAME: 'Fixture',
		GIT_AUTHOR_EMAIL: 'fixture@example.com',
		GIT_COMMITTER_NAME: 'Fixture',
		GIT_COMMITTER_EMAIL: 'fixture@example.com'
	};
}

function run(cwd: string, command: string, args: string[]) {
	const result = spawnSync(command, args, { cwd, encoding: 'utf-8', env: childEnv() });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const fixtures: string[] = [];
afterEach(() => {
	for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

/** A Git repository whose index tracks `files`, committed when `commit` names a message. */
function repository(files: Record<string, string>, commit?: string): string {
	const root = mkdtempSync(join(tmpdir(), 'apply-layout-'));
	fixtures.push(root);
	run(root, 'git', ['init', '--quiet']);
	addFiles(root, files, commit);
	return root;
}

function addFiles(root: string, files: Record<string, string>, commit?: string) {
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	run(root, 'git', ['add', '--all']);
	if (commit) run(root, 'git', ['commit', '--quiet', '-m', commit]);
}

const layout = (cwd: string, mode: string) => run(cwd, 'bun', [SCRIPT, mode]);

const ratchet = await selectRatchet(CHECKOUT);

describe('apply-layout --check', () => {
	it('maps every tracked path of this checkout', (context) => {
		if (ratchet.totality !== 'strict') return context.skip(ratchet.totality.skip);
		expect(ratchet.refusals).toEqual([]);
		const result = layout(CHECKOUT, '--check');
		expect(result.stdout).toMatch(/ tracked paths, 0 unmapped paths\n$/);
		expect(result.status).toBe(0);
	});

	it('fails on a tracked path that no rule covers', () => {
		const root = repository({ 'src/app.ts': '', 'stray/notes.md': '' });
		const result = layout(root, '--check');
		expect(result.stdout).toContain('2 tracked paths, 1 unmapped paths');
		expect(result.stdout).toContain('unmapped: stray/notes.md');
		expect(result.status).toBe(1);
	});

	it('maps a product root that the product adds in its extension', () => {
		const extension = `export default { rules: [{ from: 'voice/', to: 'apps/voice/', owner: 'voice' }] };\n`;
		const root = repository({
			'src/app.ts': '',
			'voice/server.ts': '',
			'.upstream-sync.layout.ts': extension
		});
		expect(layout(root, '--check')).toMatchObject({
			status: 0,
			stdout: '3 tracked paths, 0 unmapped paths\n'
		});
		expect(layout(root, '--renames').stdout.split('\n')).toContain(
			'voice/server.ts\tapps/voice/server.ts'
		);
	});

	it('refuses a product rule whose destination leaves the checkout', () => {
		const root = repository({
			'package.json': '{}',
			'voice/main.ts': '',
			'.upstream-sync.layout.ts': `export default { rules: [{ from: 'voice/main.ts', to: '../outside.ts', owner: 'voice' }] };\n`
		});
		const check = layout(root, '--check');
		expect(check.status).toBe(1);
		expect(check.stderr).toContain(
			'voice/main.ts moves to "../outside.ts", which is no repository path'
		);
		const renames = layout(root, '--renames');
		expect(renames.status).toBe(1);
		expect(renames.stdout).not.toContain('../outside.ts');
	});

	it('refuses an extension rule that collides with a base rule', () => {
		const extension = `export default { rules: [{ from: 'src/lib/voice/', to: 'packages/voice/', owner: 'voice' }] };\n`;
		const root = repository({
			'src/lib/voice/server.ts': '',
			'.upstream-sync.layout.ts': extension
		});
		const result = layout(root, '--check');
		expect(result.stderr).toContain('src/lib/voice/ collides with the rule for src/');
		expect(result.status).toBe(1);
	});
});

const product = (rules: readonly MoveRule[]) => ({
	'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(rules)} };\n`
});

const site = (css: string, rules: readonly MoveRule[], files: Record<string, string> = {}) => ({
	'site/package.json': '{ "name": "site" }\n',
	'site/src/app.css': css,
	...files,
	...product([
		{ from: 'site/package.json', to: 'apps/site/package.json', owner: 'site' },
		{ from: 'site/src/', to: 'apps/site/src/', owner: 'site' },
		...rules
	])
});

function treeDigest(root: string): string {
	const listed = run(root, 'git', ['ls-files', '--cached', '--others']).stdout.trim().split('\n');
	return createHash('sha256')
		.update(listed.map((path) => `${path}\0${readFileSync(join(root, path), 'utf8')}`).join('\0'))
		.digest('hex');
}

describe('stylesheet targets of the move', () => {
	it.each([
		['https://host/a b', 'url', 'outside'],
		['//host/x', 'url', 'outside'],
		['data:text/plain,a b', 'url', 'outside'],
		['#icon', 'url', 'outside'],
		['/fonts/a.woff2', 'url', 'root'],
		['./font.woff2?v=1#top', 'url', 'relative'],
		['../fonts/a.woff2', 'url', 'relative'],
		['https://host/a.css', 'style', 'outside'],
		['./a.css', 'style', 'relative'],
		['declared', 'style', 'package'],
		['@repo/ui/cfg', 'style', 'package']
	] as const)('accepts %s in a %s place as %s', (text, kind, form) => {
		expect(classifyTarget({ text, kind })).toMatchObject({ form });
	});

	it('keeps the suffix of a path target apart from its key', () => {
		expect(classifyTarget({ text: './font.woff2?v=1#top', kind: 'url' })).toEqual({
			form: 'relative',
			key: './font.woff2',
			suffix: '?v=1#top'
		});
	});

	it.each([
		['@repo/ui/logo.svg', 'url', 'Write ./name'],
		['image1.jpg', 'url', 'Write ./name'],
		['asset-key?v=1', 'url', 'Write ./name'],
		['./My Font.woff2', 'url', 'no relative path'],
		['./Local File.css', 'style', 'no relative path'],
		['/fonts/Family Name.woff2', 'url', 'no root path'],
		['@repo\\/ui/logo.svg', 'style', 'no accepted directive'],
		['/../x', 'url', 'no root path'],
		['/@fs/x', 'url', 'no root path'],
		['./%2e%2e/x', 'url', 'no relative path'],
		['pkg:alias', 'url', 'Write ./name'],
		['./font[1].woff2', 'url', 'no relative path'],
		['./schrift-ä.woff2', 'url', 'no relative path'],
		['./CON.css', 'style', 'no relative path'],
		['./trailing.', 'url', 'no relative path'],
		[`./${'a'.repeat(256)}.css`, 'style', 'no relative path'],
		['favicon.ico', 'style', 'no accepted directive'],
		['./a.css?inline', 'style', 'no relative path']
	] as const)('refuses %s in a %s place', (text, kind, reason) => {
		const verdict = classifyTarget({ text, kind });
		expect(verdict).toEqual(expect.stringContaining(reason));
		expect(verdict).toEqual(expect.stringContaining('accepted:'));
	});

	it.each([
		[
			'two rules that exchange the names of a public file that a root URL names',
			site(
				'.a { background: url("/logo.svg"); }\n',
				[
					{ from: 'site/static/logo.svg', to: 'apps/site/static/mark.svg', owner: 'site' },
					{ from: 'site/static/mark.svg', to: 'apps/site/static/logo.svg', owner: 'site' }
				],
				{ 'site/static/logo.svg': '<svg/>\n', 'site/static/mark.svg': '<svg></svg>\n' }
			),
			'site/src/app.css:1: /logo.svg selects site/static/logo.svg before the move and apps/site/static/logo.svg after it as /logo.svg'
		],
		[
			'two rules that exchange the names of the one exported file of a product workspace',
			site(
				"@import '@fork/brand/a.css';\n",
				[
					{ from: 'brand/package.json', to: 'packages/brand/package.json', owner: 'brand' },
					{ from: 'brand/a.css', to: 'packages/brand/b.css', owner: 'brand' },
					{ from: 'brand/b.css', to: 'packages/brand/a.css', owner: 'brand' }
				],
				{
					'brand/package.json': '{ "name": "@fork/brand", "exports": { "./a.css": "./a.css" } }\n',
					'brand/a.css': '.a {}\n',
					'brand/b.css': '.b {}\n'
				}
			),
			'site/src/app.css:1: @fork/brand/a.css selects brand/a.css before the move and packages/brand/a.css after it as @fork/brand/a.css'
		],
		[
			'a rule that moves a file onto the pathname of an unresolved relative asset',
			site(
				'.a { background: url("./missing.png"); }\n',
				[{ from: 'site/img/x.png', to: 'apps/site/src/missing.png', owner: 'site' }],
				{ 'site/img/x.png': 'png\n' }
			),
			'site/src/app.css:1: ./missing.png selects no file before the move and apps/site/src/missing.png after it as ./missing.png'
		],
		[
			'an ignored local file as a relative target',
			site('.a { background: url("./local.png"); }\n', [], {
				'.gitignore': 'site/src/local.png\n'
			}),
			'site/src/app.css:1: ./local.png selects site/src/local.png, which is not tracked'
		]
	])('refuses %s before any write', (_, files, refusal) => {
		const root = repository(files);
		if (refusal.endsWith('not tracked')) writeFileSync(join(root, 'site/src/local.png'), 'png\n');
		const before = treeDigest(root);
		const result = layout(root, '--check');
		expect(result.stdout).toContain(`stylesheet target ${refusal}`);
		expect(result.status).toBe(1);
		expect(treeDigest(root)).toBe(before);
	});

	it('rewrites a relative directive to the destination of the file it named', async () => {
		const root = repository(
			site(
				"@import '../styles/a.css';\n",
				[
					{ from: 'site/styles/a.css', to: 'apps/site/styles/b.css', owner: 'site' },
					{ from: 'site/styles/b.css', to: 'apps/site/styles/a.css', owner: 'site' }
				],
				{ 'site/styles/a.css': '.a {}\n', 'site/styles/b.css': '.b {}\n' }
			)
		);
		const { table } = await loadTable(root);
		expect(stylesheetSelections(table, root, trackedPaths(root))).toEqual({
			refusals: [],
			rewrites: [
				{ file: 'site/src/app.css', line: 1, literal: '../styles/a.css', next: '../styles/b.css' }
			]
		});
		expect(layout(root, '--check').status).toBe(0);
	});
});

describe('the orderings of the mapper', () => {
	it('orders by code units, so upper case comes before lower case', () => {
		expect(['b', 'B', 'a', 'Z'].sort(compareCodeUnits)).toEqual(['B', 'Z', 'a', 'b']);
	});

	it('lists forbidden pairs in code unit order, whatever order the edges come in', () => {
		const edge = (from: string): ImportEdge => ({
			from,
			line: 1,
			literalOffset: 0,
			specifier: '../../../routes/x',
			target: 'src/routes/x.ts',
			kind: 'import'
		});
		expect(
			forbiddenPairs(createMoveTable(BASE_RULES), [
				edge('src/lib/components/ui/hint.tsx'),
				edge('src/lib/components/ui/Hint.tsx')
			])
		).toEqual([
			['src/lib/components/ui/Hint.tsx', 'src/routes/x.ts'],
			['src/lib/components/ui/hint.tsx', 'src/routes/x.ts']
		]);
	});

	it('breaks alias ties by root, then key, and sorts the entries by owner and prefix', async () => {
		const moves = [
			['voice/B/f.ts', 'apps/voice/Q/f.ts', 'Voice'],
			['voice/A/g.ts', 'apps/voice/p/g.ts', 'Voice'],
			['voice/w/h.ts', 'apps/voice/w2/h.ts', 'Voice'],
			['voice/use.ts', 'apps/voice/use.ts', 'Voice'],
			['desk/m/k.ts', 'apps/desk/n/k.ts', 'desk'],
			['desk/use.ts', 'apps/desk/use.ts', 'desk']
		].map(([from, to, owner]) => ({ from, to, owner }));
		const root = repository({
			'package.json': JSON.stringify({
				imports: { '#v/*': './voice/*', '#W/*': './voice/w/*', '#d/*': './desk/*' }
			}),
			'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(moves)} };\n`,
			'voice/B/f.ts': '',
			'voice/A/g.ts': '',
			'voice/w/h.ts': '',
			'voice/use.ts': "import '#v/B/f.js';\nimport '#v/A/g.js';\nimport '#W/h.js';\n",
			'desk/m/k.ts': '',
			'desk/use.ts': "import '#d/m/k.js';\n"
		});
		const { table } = await loadTable(root);
		const edges = readImportEdges(root, [...trackedPaths(root)].reverse());
		expect(aliasImportEntries(table, edges, aliasMap(root))).toEqual([
			{ owner: 'Voice', prefix: '#W/', key: '#W/', root: 'apps/voice/w2/' },
			{ owner: 'Voice', prefix: '#v/', key: '#v/B/', root: 'apps/voice/Q/' },
			{ owner: 'desk', prefix: '#d/', key: '#d/m/', root: 'apps/desk/n/' }
		]);
	});

	it('breaks a tie of equal roots by the key in code unit order', async () => {
		const moves = [
			['voice/a/f.ts', 'apps/voice/c/f.ts'],
			['voice/B/g.ts', 'apps/voice/c/g.ts'],
			['voice/use.ts', 'apps/voice/use.ts']
		].map(([from, to]) => ({ from, to, owner: 'voice' }));
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#v/*': './voice/*' } }),
			'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(moves)} };\n`,
			'voice/a/f.ts': '',
			'voice/B/g.ts': '',
			'voice/use.ts': "import '#v/a/f.js';\nimport '#v/B/g.js';\n"
		});
		const { table } = await loadTable(root);
		const edges = readImportEdges(root, [...trackedPaths(root)].reverse());
		expect(aliasImportEntries(table, edges, aliasMap(root))).toEqual([
			{ owner: 'voice', prefix: '#v/', key: '#v/B/', root: 'apps/voice/c/' }
		]);
	});
});

describe('readImportEdges', () => {
	it('gives each edge the offset of its specifier literal in the file, also in a Svelte script', () => {
		const module = "// lead\nimport { x } from './b';\n";
		const component = '<p>hi</p>\n<script lang="ts">\n\timport { x } from \'./b\';\n</script>\n';
		const root = repository({
			'package.json': '{}',
			'b.ts': '',
			'a.ts': module,
			'c.svelte': component
		});
		const offsets = readImportEdges(root, trackedPaths(root)).map(({ from, literalOffset }) => [
			from,
			literalOffset
		]);
		expect(offsets).toEqual([
			['a.ts', module.indexOf("'./b'")],
			['c.svelte', component.indexOf("'./b'")]
		]);
	});
});

describe('checkTotality', () => {
	const tracked = ['src/lib/utils.ts', 'src/lib/utils.test.ts', ...EFFECT_LEAF_SET];
	const withRules = (...rules: MoveRule[]) =>
		createMoveTable([
			...BASE_RULES.filter((base) => !rules.some((rule) => rule.from === base.from)),
			...rules
		]);

	it('fails when two paths land on one destination', () => {
		const table = withRules({
			from: 'src/lib/old-utils.ts',
			to: 'packages/ui/src/utils.ts',
			owner: 'ui'
		});
		expect(checkTotality(table, [...tracked, 'src/lib/old-utils.ts']).sharedDestinations).toEqual([
			['packages/ui/src/utils.ts', ['src/lib/utils.ts', 'src/lib/old-utils.ts']]
		]);
	});

	it('fails when a rule sends one Effect leaf module to another owner', () => {
		const table = withRules({
			from: 'src/lib/effect/retry.ts',
			to: 'apps/web/src/lib/effect/retry.ts',
			owner: 'web'
		});
		expect(checkTotality(table, tracked).splitSets).toEqual([
			'The Effect leaf set lands in 2 places: backend packages/backend/shared/effect, web apps/web/src/lib/effect'
		]);
	});

	it('fails when a test lands apart from its subject', () => {
		const table = withRules({
			from: 'src/lib/utils.test.ts',
			to: 'apps/web/src/lib/utils.test.ts',
			owner: 'web'
		});
		expect(checkTotality(table, tracked).splitSets).toEqual([
			'src/lib/utils.test.ts lands apart from src/lib/utils.ts'
		]);
	});

	it('rejects a rule whose destination lies in another workspace', () => {
		expect(() => withRules({ from: 'src/lib/x.ts', to: 'apps/web/x.ts', owner: 'ui' })).toThrow(
			'src/lib/x.ts is owned by ui but lands in web at apps/web/x.ts'
		);
	});

	it('keeps unknown workspaces and undeclared edges out of the types', () => {
		// @ts-expect-error `cms` is no starter workspace.
		const rule: MoveRule<StarterWorkspace> = { from: 'cms/', to: 'packages/cms/', owner: 'cms' };
		// @ts-expect-error A primitive may not depend on the app.
		const edge: AllowedEdge = ['ui', 'web'];
		expect([rule.owner, edge[1], isAllowedEdge('ui', 'web'), isAllowedEdge('web', 'ui')]).toEqual([
			'cms',
			'web',
			false,
			true
		]);
	});
});

describe('layoutOf', () => {
	it('reads the layout each revision names', () => {
		const root = repository({ 'src/app.ts': '', 'package.json': '{}' }, 'flat');
		addFiles(root, { 'apps/web/package.json': '{}' }, 'workspace');
		expect([layoutOf('HEAD~1', root), layoutOf('HEAD', root)]).toEqual(['flat', 'workspace']);
		expect(() => layoutOf('missing', root)).toThrow('missing is not a commit');
	});
});

describe('apply-layout plans', () => {
	it('lists paths left at a flat location after the move', () => {
		const root = repository({
			'apps/web/src/app.ts': '',
			'apps/web/tsconfig.json': '{}',
			'scripts/static-checks.ts': '',
			'tsconfig.json': '{}'
		});
		expect(layout(root, '--stragglers')).toMatchObject({ status: 0, stdout: '' });
		addFiles(root, { 'src/late.ts': '' });
		expect(layout(root, '--stragglers')).toMatchObject({ status: 1, stdout: 'src/late.ts\n' });
	});

	it('rewrites the specifiers the move breaks', () => {
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#lib/*': './src/lib/*' } }),
			'src/lib/effect/errors.ts': '',
			'src/lib/confect/support/fields.ts': '',
			'src/lib/confect/x.ts':
				"import { E } from '../effect/errors';\nimport { F } from './support/fields';\n",
			'src/lib/emails/templates/types.ts':
				"import type { F } from '../../confect/support/fields';\n",
			'src/lib/components/ui/button/index.ts': '',
			'src/routes/page.ts': "import { Button } from '#lib/components/ui/button/index.js';\n",
			'src/lib/content/legal-metadata.ts': '',
			'scripts/path-sets.ts': '',
			'scripts/export-profile.ts': "import { pathSets } from './path-sets';\n",
			'scripts/template-setup.ts':
				"import { isIsoCalendarDate } from '../src/lib/content/legal-metadata';\nimport { pathSets } from './path-sets';\nimport { button } from '#lib/components/ui/button/index.js';\n",
			'scripts/dev.ts': "import { pathSets } from './path-sets';\n"
		});
		expect(layout(root, '--specifiers').stdout.trim().split('\n').sort()).toEqual([
			'apps/web/scripts/dev.ts\t./path-sets\t@repo/tooling/src/path-sets.ts',
			'apps/web/src/routes/page.ts\t#lib/components/ui/button/index.js\t@repo/ui/src/components/ui/button/index.ts',
			'packages/backend/confect/x.ts\t../effect/errors\t../shared/effect/errors',
			'packages/emails/src/templates/types.ts\t../../confect/support/fields\t@repo/backend/confect/support/fields.ts',
			'scripts/export-profile.ts\t./path-sets\t../packages/tooling/src/path-sets',
			'scripts/template-setup.ts\t#lib/components/ui/button/index.js\t../packages/ui/src/components/ui/button/index.js',
			'scripts/template-setup.ts\t../src/lib/content/legal-metadata\t../apps/web/src/lib/content/legal-metadata',
			'scripts/template-setup.ts\t./path-sets\t../packages/tooling/src/path-sets'
		]);
	});

	it('names a declaration file and a produced file by their real names in another workspace', () => {
		const root = repository({
			'package.json': '{}',
			'src/lib/convex/_generated/dataModel.d.ts': '',
			'src/lib/confect/templates.ts': "import { templates } from '../emails/generated/index.js';\n",
			'src/routes/page.ts': "import type { Id } from '../lib/convex/_generated/dataModel';\n"
		});
		expect(layout(root, '--specifiers').stdout.trim().split('\n').sort()).toEqual([
			'apps/web/src/routes/page.ts\t../lib/convex/_generated/dataModel\t@repo/backend/convex/_generated/dataModel.d.ts',
			'packages/backend/confect/templates.ts\t../emails/generated/index.js\t@repo/emails/src/generated/index.ts'
		]);
	});

	it('plans the same rewrite for a TSX importer as for a TS importer', () => {
		const load = "export const load = () => import('../src/lib/config/site');\n";
		const root = repository({
			'package.json': '{}',
			'.upstream-sync.layout.ts': `export default { rules: [{ from: 'desktop/', to: 'apps/desktop/', owner: 'desktop' }] };\n`,
			'src/lib/config/site.ts': '',
			'desktop/entry.ts': load,
			'desktop/entry.tsx': `export const Hint = () => <p>Press \` to open</p>;\n${load}`
		});
		expect(layout(root, '--specifiers').stdout.trim().split('\n').sort()).toEqual([
			'apps/desktop/entry.ts\t../src/lib/config/site\t@repo/product-config/src/config/site.ts',
			'apps/desktop/entry.tsx\t../src/lib/config/site\t@repo/product-config/src/config/site.ts'
		]);
	});

	it('plans the new name of a file that a rule renames', () => {
		const root = repository({
			'package.json': '{}',
			'.upstream-sync.layout.ts': `export default { rules: [
				{ from: 'voice/old.ts', to: 'apps/voice/renamed.ts', owner: 'voice' },
				{ from: 'voice/button/index.tsx', to: 'apps/voice/pane/view.tsx', owner: 'voice' },
				{ from: 'voice/use.ts', to: 'apps/voice/use.ts', owner: 'voice' }
			] };\n`,
			'voice/old.ts': '',
			'voice/button/index.tsx': '',
			'voice/use.ts': [
				"import { a } from './old';",
				"import { b } from './old.js';",
				"import { c } from './button';",
				"import { d } from './button/index.js';",
				''
			].join('\n')
		});
		expect(layout(root, '--specifiers').stdout.trim().split('\n').sort()).toEqual([
			'apps/voice/use.ts\t./button\t./pane/view',
			'apps/voice/use.ts\t./button/index.js\t./pane/view.js',
			'apps/voice/use.ts\t./old\t./renamed',
			'apps/voice/use.ts\t./old.js\t./renamed.js'
		]);
	});

	it('keeps an alias that one prefix entry of its workspace still serves and rewrites the others', () => {
		const moves = [
			['old.ts', 'renamed.ts'],
			['kept.ts', 'kept.ts'],
			['area/old.ts', 'moved/old.ts'],
			['area/kept.ts', 'area/kept.ts'],
			['use.ts', 'use.ts']
		].map(([from, to]) => ({ from: `voice/${from}`, to: `apps/voice/${to}`, owner: 'voice' }));
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#voice/*': './voice/*' } }),
			'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(moves)} };\n`,
			'voice/old.ts': '',
			'voice/kept.ts': '',
			'voice/area/old.ts': '',
			'voice/area/kept.ts': '',
			'voice/use.ts': ['old', 'kept', 'area/old', 'area/kept']
				.map((name) => `import '#voice/${name}.js';\n`)
				.join('')
		});
		const specifiers = layout(root, '--specifiers');
		expect(specifiers.status).toBe(0);
		expect(specifiers.stdout.trim().split('\n').sort()).toEqual([
			'apps/voice/use.ts\t#voice/area/old.js\t./moved/old.js',
			'apps/voice/use.ts\t#voice/old.js\t./renamed.js'
		]);
	});

	function backendPlan(importers: Record<string, string>) {
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#backend/*': './flat/backend/*' } }),
			'flat/backend/value.ts': '',
			'flat/backend/confect/nested.ts': '',
			...Object.fromEntries(
				Object.entries(importers).map(([file, specifier]) => [
					`flat/backend/${file}`,
					`import '${specifier}';\n`
				])
			)
		});
		const table = createMoveTable([
			{ from: 'flat/backend/', to: 'packages/backend/', owner: 'backend' }
		]);
		return plannedSpecifiers(table, readImportEdges(root, trackedPaths(root)), aliasMap(root));
	}

	it('gives an alias to a file at the root of a starter workspace a relative path', () => {
		expect(backendPlan({ 'use.ts': '#backend/value.js' })).toEqual([
			{ file: 'packages/backend/use.ts', specifier: '#backend/value.js', next: './value.js' }
		]);
	});

	it('keeps a nested alias of a starter workspace beside imports of a file at its root', () => {
		const plan = backendPlan({
			'a.ts': '#backend/value.js',
			'b.ts': '#backend/value.js',
			'c.ts': '#backend/confect/nested.js'
		});
		expect(plan.sort((x, y) => x.file.localeCompare(y.file))).toEqual([
			{ file: 'packages/backend/a.ts', specifier: '#backend/value.js', next: './value.js' },
			{ file: 'packages/backend/b.ts', specifier: '#backend/value.js', next: './value.js' }
		]);
	});

	it('gives the generator the prefix entry that keeps an alias', async () => {
		const moves = [
			['area/old.ts', 'moved/old.ts'],
			['area/kept.ts', 'area/kept.ts'],
			['use.ts', 'use.ts']
		].map(([from, to]) => ({ from: `voice/${from}`, to: `apps/voice/${to}`, owner: 'voice' }));
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#voice/*': './voice/*' } }),
			'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(moves)} };\n`,
			'voice/area/old.ts': '',
			'voice/area/kept.ts': '',
			'voice/use.ts': "import '#voice/area/kept.js';\nimport '#voice/area/old.js';\n"
		});
		const { table } = await loadTable(root);
		expect(
			aliasImportEntries(table, readImportEdges(root, trackedPaths(root)), aliasMap(root))
		).toEqual([{ owner: 'voice', prefix: '#voice/', key: '#voice/', root: 'apps/voice/' }]);
	});

	it('gives an alias into another product workspace a relative path', () => {
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#voice/*': './voice/*' } }),
			'.upstream-sync.layout.ts': `export default { rules: [
				{ from: 'voice/', to: 'apps/voice/', owner: 'voice' },
				{ from: 'desktop/', to: 'apps/desktop/', owner: 'desktop' }
			] };\n`,
			'voice/item.ts': '',
			'voice/use.ts': "import '#voice/item.js';\n",
			'desktop/use.ts': "import '#voice/item.js';\n"
		});
		const specifiers = layout(root, '--specifiers');
		expect(specifiers.status).toBe(0);
		expect(specifiers.stdout.trim().split('\n')).toEqual([
			'apps/desktop/use.ts\t#voice/item.js\t../voice/item.js'
		]);
	});

	it('plans the same alias rewrites for every order of the tracked paths', async () => {
		const moves = [
			['a/f.ts', 'c/f.ts'],
			['b/g.ts', 'c/g.ts'],
			['a/use.ts', 'a/use.ts'],
			['b/use.ts', 'b/use.ts']
		].map(([from, to]) => ({ from: `voice/${from}`, to: `apps/voice/${to}`, owner: 'voice' }));
		const root = repository({
			'package.json': JSON.stringify({ imports: { '#voice/*': './voice/*' } }),
			'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(moves)} };\n`,
			'voice/a/f.ts': '',
			'voice/b/g.ts': '',
			'voice/a/use.ts': "import '#voice/a/f.js';\n",
			'voice/b/use.ts': "import '#voice/b/g.js';\n"
		});
		const { table } = await loadTable(root);
		const paths = trackedPaths(root);
		const plan = (order: readonly string[]) =>
			plannedSpecifiers(table, readImportEdges(root, order), aliasMap(root));
		const rewritten = [
			{ file: 'apps/voice/b/use.ts', specifier: '#voice/b/g.js', next: '../c/g.js' }
		];
		expect(plan(paths)).toEqual(rewritten);
		expect(plan([...paths].reverse())).toEqual(rewritten);
	});

	it('resolves a runtime extension to the TypeScript source of its kind', () => {
		const moves = [
			['only.mts', 'module.mts'],
			['only.ts', 'script.ts'],
			['other.cts', 'common.cts'],
			['other.ts', 'plain.ts'],
			['Thing.tsx', 'View.tsx'],
			['Thing.ts', 'model.ts'],
			['button/index.tsx', 'pane/index.tsx'],
			['use.mts', 'use.mts'],
			['use.cts', 'use.cts'],
			['use.tsx', 'use.tsx']
		].map(([from, to]) => ({ from: `voice/${from}`, to: `apps/voice/${to}`, owner: 'voice' }));
		const root = repository({
			'package.json': '{}',
			'.upstream-sync.layout.ts': `export default { rules: ${JSON.stringify(moves)} };\n`,
			'voice/only.mts': '',
			'voice/only.ts': '',
			'voice/other.cts': '',
			'voice/other.ts': '',
			'voice/Thing.tsx': '',
			'voice/Thing.ts': '',
			'voice/button/index.tsx': '',
			'voice/use.mts': "import './only.mjs';\n",
			'voice/use.cts': "require('./other.cjs');\n",
			'voice/use.tsx': "import './Thing.jsx';\nimport './button';\n"
		});
		const specifiers = layout(root, '--specifiers');
		expect(specifiers.status).toBe(0);
		expect(specifiers.stdout.trim().split('\n').sort()).toEqual([
			'apps/voice/use.cts\t./other.cjs\t./common.cjs',
			'apps/voice/use.mts\t./only.mjs\t./module.mjs',
			'apps/voice/use.tsx\t./Thing.jsx\t./View.jsx',
			'apps/voice/use.tsx\t./button\t./pane'
		]);
	});

	it('prints the forbidden pairs and fails when the table does not map the checkout', () => {
		const root = repository({
			'package.json': '{}',
			'scripts/static-checks.ts': '',
			'scripts/dev.ts': "import { run } from './static-checks';\n",
			'src/routes/x.ts': '',
			'src/lib/components/ui/hint.tsx':
				"export const Hint = () => <p>Press ` to open</p>;\nexport const load = () => import('../../../routes/x');\n"
		});
		expect(layout(root, '--edges')).toMatchObject({
			status: 0,
			stdout:
				'scripts/dev.ts\tscripts/static-checks.ts\nsrc/lib/components/ui/hint.tsx\tsrc/routes/x.ts\n'
		});
		addFiles(root, { 'stray/notes.md': '' });
		const unmapped = layout(root, '--edges');
		expect(unmapped.status).toBe(1);
		expect(unmapped.stdout).toContain('scripts/dev.ts\tscripts/static-checks.ts\n');
		expect(unmapped.stderr).toContain('unmapped: stray/notes.md');
	});
});

describe('selectRatchet', () => {
	const copy = { 'package.json': JSON.stringify({ name: 'saas-starter' }), 'src/app.ts': '' };
	const extension = (body: string) =>
		`export default { rules: [{ from: 'voice/', to: 'apps/voice/', owner: 'voice' }]${body} };\n`;

	it.each([
		['the repository name alone', { GITHUB_REPOSITORY: UPSTREAM_REPOSITORY }, true],
		['the variable alone', { [UPSTREAM_CONTEXT]: '1' }, true],
		['another repository name', { GITHUB_REPOSITORY: 'someone/product' }, false],
		['neither', {}, false]
	])('holds the starter table and known edges with %s', async (_, env, upstream) => {
		const selected = await selectRatchet(repository(copy), env);
		const skip = {
			skip: expect.stringMatching(new RegExp(`${UPSTREAM_CONTEXT}=1.*${UPSTREAM_REPOSITORY}`))
		};
		expect(selected).toMatchObject(
			upstream
				? { totality: 'strict', knownEdges: 'starter' }
				: { totality: skip, knownEdges: skip }
		);
	});

	it('skips both checks in an unmarked copy without the upstream context', async () => {
		const root = repository({ ...copy, 'stray/notes.md': '' });
		const selected = await selectRatchet(root, {});
		const skip = { skip: expect.stringContaining(UPSTREAM_REPOSITORY) };
		expect(selected).toMatchObject({ totality: skip, knownEdges: skip });
		expect(layout(root, '--check')).toMatchObject({ status: 1 });
	});

	it('holds totality in a marked product with an extension file', async () => {
		const root = repository({
			...copy,
			'.upstream-sync.json': '{}',
			'.upstream-sync.layout.ts': extension(''),
			'voice/server.ts': '',
			'desktop/main.ts': ''
		});
		const selected = await selectRatchet(root, {});
		expect(selected).toMatchObject({
			totality: 'strict',
			knownEdges: { skip: expect.stringContaining('apply-layout.ts --edges') }
		});
		expect(checkTotality(selected.table, trackedPaths(root)).unmapped).toEqual(['desktop/main.ts']);
	});

	it('loads the content inputs of an extension file and refuses a directory outside the checkout', async () => {
		const loaded = await loadTable(
			repository({
				...copy,
				'.upstream-sync.layout.ts': extension(", contentInputs: [['voice', 'prompts/']]")
			})
		);
		expect(loaded).toMatchObject({
			refusals: [],
			extension: { contentInputs: [['voice', 'prompts/']] }
		});
		const refused = await loadTable(
			repository({
				...copy,
				'.upstream-sync.layout.ts': extension(", contentInputs: [['voice', '../prompts/']]")
			})
		);
		expect(refused.refusals).toEqual([expect.stringContaining('contentInputs?: [workspace')]);
	});

	it("compares a product's forbidden pairs with its own knownEdges", async () => {
		const root = repository({
			...copy,
			'.upstream-sync.layout.ts': extension(
				", knownEdges: [['src/lib/components/ui/a.ts', 'src/routes/x.ts']]"
			),
			'voice/server.ts': '',
			'src/routes/x.ts': '',
			'src/lib/components/ui/a.ts': "import '../../../routes/x';\n"
		});
		const found = async () => {
			const selected = await selectRatchet(root, { [UPSTREAM_CONTEXT]: '1' });
			const known = selected.knownEdges;
			if (known === 'starter' || 'skip' in known) throw new Error('no product list selected');
			return compareEdges(
				forbiddenPairs(selected.table, readImportEdges(root, trackedPaths(root))),
				known
			);
		};
		expect(await found()).toEqual({ added: [], gone: [] });
		addFiles(root, { 'src/lib/components/ui/b.ts': "import '../../../routes/x';\n" });
		expect(await found()).toEqual({
			added: ['src/lib/components/ui/b.ts -> src/routes/x.ts'],
			gone: []
		});
	});
});
