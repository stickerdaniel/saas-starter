import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	bunfigProblems,
	graphProblems,
	packageProblems,
	pathProblems,
	readCheckout,
	registryProblems,
	sources,
	summary,
	type Checkout,
	type Manifest,
	type Workspace
} from './check-workspace-graph.ts';

type Dependencies = Readonly<Record<string, string>>;

const workspace = (
	root: `${string}/`,
	name: string,
	dependencies: Dependencies = {},
	extra: Omit<Manifest, 'name' | 'dependencies'> = {}
): Workspace => ({ root, manifest: { name, dependencies, ...extra } });

const linked = (...names: string[]): Dependencies =>
	Object.fromEntries(names.map((name) => [name, 'workspace:*']));

const STARTER: readonly Workspace[] = [
	workspace('apps/web/', '@repo/web', linked('@repo/backend', '@repo/ui'), {
		imports: { '#lib/*': './src/lib/*' },
		devDependencies: { '@sveltejs/kit': '3.0.0', svelte: '5.59.1', ...linked('@repo/tooling') }
	}),
	workspace('packages/backend/', '@repo/backend', {
		...linked('@repo/emails', '@repo/product-config'),
		effect: '4.1.4'
	}),
	workspace('packages/emails/', '@repo/emails', linked('@repo/ui', '@repo/product-config')),
	workspace('packages/ui/', '@repo/ui', {}, { peerDependencies: { svelte: '5.59.1' } }),
	workspace('packages/product-config/', '@repo/product-config'),
	workspace('packages/tooling/', '@repo/tooling')
];

const registryConfig = (css: string, aliases?: Readonly<Record<string, string>>) =>
	JSON.stringify({ tailwind: { css }, aliases });

const REGISTRY: Readonly<Record<string, string>> = {
	'packages/ui/src/components/ui/primitives.css': '',
	'packages/ui/components.json': registryConfig('src/components/ui/primitives.css'),
	'packages/emails/components.json': registryConfig('../ui/src/components/ui/primitives.css', {
		ui: '../ui/src/components/ui',
		utils: '#lib/utils'
	})
};

function checkout(
	workspaces: readonly Workspace[] = STARTER,
	given: Readonly<Record<string, string>> = {},
	bunfigs?: ReadonlyMap<'' | `${string}/`, unknown>
): Checkout {
	const files = { ...REGISTRY, ...given };
	return {
		manifest: { name: 'saas-starter', workspaces: ['apps/*', 'packages/*'] },
		workspaces,
		files: Object.keys(files),
		text: (path) => files[path]!,
		bunfigs:
			bunfigs ??
			new Map([
				['' as const, { env: false }],
				...workspaces.map(({ root }) => [root, { env: false }] as const)
			]),
		membership: []
	};
}

const replaced = (name: string, change: (current: Workspace) => Workspace) =>
	STARTER.map((current) => (current.manifest.name === name ? change(current) : current));

const withDependencies = (name: string, dependencies: Dependencies) =>
	replaced(name, (current) => ({
		...current,
		manifest: {
			...current.manifest,
			dependencies: { ...current.manifest.dependencies, ...dependencies }
		}
	}));

const problemsOf = (tree: Checkout) => graphProblems(tree).problems;

describe('rules 1 to 4: the declared graph', () => {
	it('passes the starter graph and a product workspace between the app and the backend', () => {
		const gateway = workspace('apps/voice-gateway/', 'voice-gateway', linked('@repo/backend'));
		const tree = [...withDependencies('@repo/web', linked('voice-gateway')), gateway];
		expect(problemsOf(checkout(tree))).toEqual([]);
	});

	it('fails an edge outside the allowed list, also one that the closure would reach', () => {
		expect(problemsOf(checkout(withDependencies('@repo/ui', linked('@repo/backend'))))).toEqual([
			'rule 1: @repo/ui -> @repo/backend is no allowed edge',
			'rule 3: @repo/backend -> @repo/emails closes a cycle',
			'rule 3: @repo/emails -> @repo/ui closes a cycle',
			'rule 3: @repo/ui -> @repo/backend closes a cycle'
		]);
		expect(problemsOf(checkout(withDependencies('@repo/backend', linked('@repo/ui'))))).toEqual([
			'rule 1: @repo/backend -> @repo/ui is no allowed edge'
		]);
	});

	it('keeps a development edge in devDependencies', () => {
		expect(problemsOf(checkout(withDependencies('@repo/ui', linked('@repo/tooling'))))).toEqual([
			'rule 1: @repo/ui -> @repo/tooling is for development only and sits in dependencies'
		]);
	});

	it('fails a starter workspace that reaches another through a product workspace', () => {
		const third = workspace('packages/third/', 'third', linked('@repo/ui'));
		const tree = [...withDependencies('@repo/product-config', linked('third')), third];
		expect(problemsOf(checkout(tree))).toEqual([
			'rule 2: @repo/product-config reaches @repo/ui through third'
		]);
	});

	it('fails a cycle and names both edges', () => {
		const tree = [
			...STARTER,
			workspace('packages/first/', 'first', linked('second')),
			workspace('packages/second/', 'second', linked('first'))
		];
		expect(problemsOf(checkout(tree))).toEqual([
			'rule 3: first -> second closes a cycle',
			'rule 3: second -> first closes a cycle'
		]);
	});

	it('fails a workspace dependency on an absent member or with another protocol', () => {
		const absent = STARTER.filter(({ manifest }) => manifest.name !== '@repo/ui');
		expect(problemsOf(checkout(absent))).toEqual([
			'rule 4: @repo/emails declares @repo/ui, which is no workspace of this checkout',
			'rule 4: @repo/web declares @repo/ui, which is no workspace of this checkout'
		]);
		expect(
			problemsOf(checkout(withDependencies('@repo/web', { '@repo/ui': 'workspace:^' })))
		).toEqual(['rule 4: @repo/web declares @repo/ui as workspace:^, not as workspace:*']);
	});

	it('reads a local target under another key as an edge to its member', () => {
		expect(
			problemsOf(checkout(withDependencies('@repo/ui', { 'backend-alias': 'file:../backend' })))
		).toEqual([
			'rule 1: @repo/ui -> @repo/backend is no allowed edge',
			'rule 3: @repo/backend -> @repo/emails closes a cycle',
			'rule 3: @repo/emails -> @repo/ui closes a cycle',
			'rule 3: @repo/ui -> @repo/backend closes a cycle',
			'rule 4: @repo/ui declares backend-alias as file:../backend, not as workspace:*'
		]);
		const gateway = workspace('apps/voice-gateway/', 'voice-gateway', {
			ui: 'link:../../packages/ui'
		});
		const tree = [
			...withDependencies('@repo/product-config', { gateway: '../../apps/voice-gateway' }),
			gateway
		];
		expect(problemsOf(checkout(tree))).toEqual([
			'rule 2: @repo/product-config reaches @repo/ui through voice-gateway',
			'rule 4: @repo/product-config declares gateway as ../../apps/voice-gateway, not as workspace:*',
			'rule 4: voice-gateway declares ui as link:../../packages/ui, not as workspace:*'
		]);
	});

	it('keeps an edge of a product workspace into the tooling in devDependencies', () => {
		const gateway = workspace('apps/voice-gateway/', 'voice-gateway', linked('@repo/tooling'));
		expect(problemsOf(checkout([...STARTER, gateway]))).toEqual([
			'rule 1: voice-gateway -> @repo/tooling is for development only and sits in dependencies'
		]);
	});
});

describe('the members of the checkout', () => {
	let directory: string | undefined;
	afterEach(() => {
		if (directory) rmSync(directory, { recursive: true, force: true });
		directory = undefined;
	});
	const tree = (files: Record<string, string>) => {
		directory = mkdtempSync(join(tmpdir(), 'workspace-graph-'));
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(directory, path)), { recursive: true });
			writeFileSync(join(directory, path), text);
		}
		return directory;
	};
	const manifest = (name: string) => JSON.stringify({ name });

	it('reads members from the workspace patterns and keeps a directory without a manifest out of them', () => {
		const root = tree({
			'package.json': JSON.stringify({ workspaces: ['apps/*', 'packages/ui', 'packages/gone'] }),
			'apps/web/package.json': manifest('@repo/web'),
			'apps/web/src/page.ts': '',
			'apps/admin/src/page.ts': '',
			'packages/ui/package.json': manifest('@repo/ui'),
			'packages/stray/package.json': manifest('stray'),
			'packages/ui/bunfig.toml': 'env = false\n[env]\nx = 1\n'
		});
		const read = readCheckout(root, []);
		expect(read.workspaces.map(({ root: member }) => member)).toEqual([
			'apps/web/',
			'packages/ui/'
		]);
		expect(read.membership).toEqual([
			'rule 4: the workspace pattern packages/gone names no directory',
			'rule 4: packages/stray holds a package.json and matches no workspace pattern'
		]);
		expect(bunfigProblems(read)).toContainEqual(
			expect.stringMatching(/^rule 7: packages\/ui\/bunfig\.toml does not parse: /)
		);
	});

	it('stops on a listed path that the checkout does not hold', () => {
		const root = tree({ 'package.json': '{}', 'src/page.ts': '' });
		symlinkSync('src', join(root, 'linked'));
		expect(readCheckout(root, ['src/page.ts', 'linked', '']).files).toEqual(['src/page.ts']);
		expect(() => readCheckout(root, ['src/page.ts\nsrc/gone.ts', 'linked'])).toThrow(
			'The file list names paths that the checkout does not hold:\nsrc/page.ts\nsrc/gone.ts'
		);
	});
});

describe('rule 5: paths stay inside their workspace', () => {
	const pathsOf = (files: Record<string, string>, tree = STARTER) => {
		const read = checkout(tree, files);
		return pathProblems(read, sources(read)).problems;
	};

	it('fails a relative import into another workspace', () => {
		expect(
			pathsOf({ 'apps/web/src/page.ts': "import '../../../packages/backend/convex/schema.ts';" })
		).toEqual([
			'rule 5: apps/web/src/page.ts:1 names ../../../packages/backend/convex/schema.ts, which resolves to packages/backend/convex/schema.ts in @repo/backend, outside @repo/web'
		]);
	});

	it('fails an alias that resolves into another workspace and names both owners', () => {
		const tree = replaced('@repo/web', (current) => ({
			...current,
			manifest: { ...current.manifest, imports: { '#backend/*': '../../packages/backend/*' } }
		}));
		expect(
			pathsOf({ 'apps/web/src/page.ts': "import '#backend/convex/schema.ts';" }, tree)
		).toEqual([
			'rule 5: apps/web/src/page.ts:1 names #backend/convex/schema.ts, which resolves to packages/backend/convex/schema.ts in @repo/backend, outside @repo/web'
		]);
	});

	it('fails a stylesheet source path into another workspace', () => {
		expect(
			pathsOf({
				'apps/web/src/routes/layout.css': "@source '../../../../packages/backend/convex';"
			})
		).toEqual([
			'rule 5: apps/web/src/routes/layout.css:1 names ../../../../packages/backend/convex, which resolves to packages/backend/convex in @repo/backend, outside @repo/web'
		]);
	});

	it('passes reads into the own install, an own alias and the content input of the app', () => {
		expect(
			pathsOf({
				'apps/web/src/routes/layout.css': [
					"@import 'tailwindcss' source('..');",
					"@source '../../node_modules/svelte-streamdown/dist/**/*.{js,svelte}';",
					"@source not '../lib/emails';"
				].join('\n'),
				'apps/web/src/lib/chat/reactivity.test.ts': [
					"import { flushSync } from '../../../node_modules/svelte/src/index-client.js';",
					"import { types } from '#lib/chat/types.ts';"
				].join('\n'),
				'apps/web/src/lib/docs/source.server.ts':
					"const pages = import.meta.glob('../../../../../docs/**/*.md', { query: '?raw' });",
				'apps/web/src/lib/schema.ts': "const schema = new URL('./schema.json', import.meta.url);"
			})
		).toEqual([]);
	});

	it('fails a file URL, a rooted URL and a rooted path, which it does not resolve, and passes external URLs', () => {
		expect(
			pathsOf({
				'packages/ui/src/a.ts': [
					"export const file = new URL('file:///checkout/packages/backend/convex/schema.ts', import.meta.url);",
					"export const rooted = new URL('/checkout/packages/backend/convex/schema.ts', import.meta.url);",
					"export const site = new URL('https://example.com/a.json', import.meta.url);",
					"export const self = new URL('#top', import.meta.url);",
					"export const resolved = resolve(import.meta.dirname, '/checkout/packages/backend/x.ts');"
				].join('\n')
			})
		).toEqual([
			'rule 5: packages/ui/src/a.ts:1 names file:///checkout/packages/backend/convex/schema.ts, a filesystem URL that rule 5 does not resolve; write a path relative to the module',
			'rule 5: packages/ui/src/a.ts:2 names /checkout/packages/backend/convex/schema.ts, a filesystem URL that rule 5 does not resolve; write a path relative to the module',
			'rule 5: packages/ui/src/a.ts:5 names /checkout/packages/backend/x.ts, a filesystem path that rule 5 does not resolve; write a path relative to the module'
		]);
	});

	it('fails an import through a conditional imports entry, which it does not read', () => {
		const tree = replaced('@repo/ui', (current) => ({
			...current,
			manifest: { ...current.manifest, imports: { '#fx': { default: 'effect/Effect' } } }
		}));
		expect(pathsOf({ 'packages/ui/src/a.ts': "import * as Effect from '#fx';" }, tree)).toEqual([
			'rule 5: packages/ui/src/a.ts:1 names #fx through the imports entry #fx of packages/ui/package.json, whose conditional target rules 5 and 6 do not read'
		]);
	});

	it('picks an exact imports key before a pattern and the longer pattern prefix first, as Bun and Node do', () => {
		const ui = (imports: Manifest['imports']) =>
			replaced('@repo/ui', (current) => ({
				...current,
				manifest: { ...current.manifest, imports }
			}));
		const importing = (specifier: string) => ({
			'packages/ui/src/a.ts': `import '${specifier}';`
		});
		const unread = (form: string, key = '#fx') =>
			`rule 5: packages/ui/src/a.ts:1 names ${key} through the imports entry ${key} of packages/ui/package.json, whose ${form} target rules 5 and 6 do not read`;
		expect(
			pathsOf(importing('#fx'), ui({ '#*': './src/*', '#fx': { default: 'effect/Effect' } }))
		).toEqual([unread('conditional')]);
		expect(pathsOf(importing('#fx'), ui({ '#*': './src/*', '#fx': ['./src/fx.ts'] }))).toEqual([
			unread('array')
		]);
		expect(pathsOf(importing('#fx'), ui({ '#*': './src/*', '#fx': 'node:fs' }))).toEqual([
			unread('absolute or URL')
		]);
		expect(pathsOf(importing('#fx'), ui({ '#*': './src/*', '#fx': '/checkout/fx.ts' }))).toEqual([
			unread('absolute or URL')
		]);
		expect(pathsOf(importing('#backend'), ui({ '#*': '../backend/*', '#backend': null }))).toEqual(
			[]
		);
		expect(
			pathsOf(
				importing('#a/b/schema.ts'),
				ui({ '#a/*': './src/*', '#a/b/*': '../backend/convex/*' })
			)
		).toEqual([
			'rule 5: packages/ui/src/a.ts:1 names #a/b/schema.ts, which resolves to packages/backend/convex/schema.ts in @repo/backend, outside @repo/ui'
		]);
		expect(pathsOf(importing('#x/backend'), ui({ '#x/*': '../*/src/*.ts' }))).toEqual([
			'rule 5: packages/ui/src/a.ts:1 names #x/backend, which resolves to packages/backend/src/backend.ts in @repo/backend, outside @repo/ui'
		]);
	});

	it("passes a product's declared content input and fails an undeclared one", () => {
		const gateway = workspace('apps/voice-gateway/', 'voice-gateway');
		const files = {
			'apps/voice-gateway/src/prompts.ts':
				"const prompts = import.meta.glob('../../../prompts/**/*.md', { query: '?raw' });"
		};
		const read = (contentInputs: Checkout['contentInputs']) => {
			const tree = { ...checkout([...STARTER, gateway], files), contentInputs };
			return pathProblems(tree, sources(tree)).problems;
		};
		expect(read([['voice-gateway', 'prompts/']])).toEqual([]);
		expect(read([['@repo/web', 'prompts/']])).toEqual([
			'rule 5: apps/voice-gateway/src/prompts.ts:1 names ../../../prompts/**/*.md, which resolves to prompts in the root, outside voice-gateway'
		]);
	});

	it('fails a glob, a URL and a read of a path outside the workspace', () => {
		expect(
			pathsOf({
				'packages/ui/src/a.ts': [
					"const pages = import.meta.glob(['/src/**/*.svelte', '../../../docs/*.md']);",
					"const schema = new URL('../../../.env-convex.schema', import.meta.url);",
					"const runner = join(import.meta.dirname, '../../tooling/src/runner.ps1');"
				].join('\n')
			})
		).toEqual([
			'rule 5: packages/ui/src/a.ts:1 names ../../../docs/*.md, which resolves to docs in the root, outside @repo/ui',
			'rule 5: packages/ui/src/a.ts:2 names ../../../.env-convex.schema, which resolves to .env-convex.schema in the root, outside @repo/ui',
			'rule 5: packages/ui/src/a.ts:3 names ../../tooling/src/runner.ps1, which resolves to packages/tooling/src/runner.ps1 in @repo/tooling, outside @repo/ui'
		]);
	});
});

describe('rules 5 and 6 on static forms beyond imports', () => {
	it('reads a Svelte template import, a stylesheet url() and the entries of a TypeScript project', () => {
		expect(
			problemsOf(
				checkout(STARTER, {
					'apps/web/src/Probe.svelte':
						"{#await import('../../../packages/backend/convex/schema.ts')}loading{/await}\n",
					'apps/web/src/probe.css': [
						'@import url("../../../packages/ui/src/tokens.css");',
						'@import url("undeclared-probe/style.css");',
						".icon { background: url('./icon.svg'); }",
						'.font { src: url(__BASEURL__/fonts/outfit.woff2); }',
						".logo { background: url('../../../packages/ui/static/logo.svg'); }"
					].join('\n'),
					'apps/web/tsconfig.probe.json': JSON.stringify({
						extends: '../../tsconfig.base.json',
						compilerOptions: {
							paths: { probe: ['../../packages/backend/convex/schema.ts'] },
							types: ['undeclared-types']
						}
					})
				})
			)
		).toEqual([
			'rule 5: apps/web/src/Probe.svelte:1 names ../../../packages/backend/convex/schema.ts, which resolves to packages/backend/convex/schema.ts in @repo/backend, outside @repo/web',
			'rule 5: apps/web/src/probe.css:1 names ../../../packages/ui/src/tokens.css, which resolves to packages/ui/src/tokens.css in @repo/ui, outside @repo/web',
			'rule 5: apps/web/src/probe.css:5 names ../../../packages/ui/static/logo.svg, which resolves to packages/ui/static/logo.svg in @repo/ui, outside @repo/web',
			'rule 5: apps/web/tsconfig.probe.json:1 names ../../packages/backend/convex/schema.ts, which resolves to packages/backend/convex/schema.ts in @repo/backend, outside @repo/web',
			'rule 6: apps/web/src/probe.css:2 imports undeclared-probe/style.css, and @repo/web declares no undeclared-probe',
			'rule 6: apps/web/tsconfig.probe.json:1 imports undeclared-types, and @repo/web declares no undeclared-types',
			expect.stringMatching(
				/^text contract: apps\/web\/src\/probe\.css:4: __BASEURL__\/fonts\/outfit\.woff2 is a bare URL/
			)
		]);
	});

	it('refuses a stylesheet target outside the text contract and passes the accepted forms', () => {
		expect(
			problemsOf(
				checkout(STARTER, {
					'apps/web/src/forms.css': [
						".a { background: url('image1.jpg'); }",
						".b { src: url('./My Font.woff2'); }",
						".c { background: url('/@fs/x'); }",
						".d { background: url('./font.woff2?v=1#top'); }",
						".e { background: url('https://host/a b'); }",
						".f { background: url('data:text/plain,a b'); }",
						".g { background: url('/fonts/a.woff2'); }"
					].join('\n'),
					'apps/web/scripts/directory.ts': "export const up = new URL('../', import.meta.url);\n"
				})
			)
		).toEqual([
			expect.stringMatching(
				/^text contract: apps\/web\/src\/forms\.css:1: image1\.jpg is a bare URL/
			),
			expect.stringMatching(
				/^text contract: apps\/web\/src\/forms\.css:2: \.\/My Font\.woff2 is no relative path/
			),
			expect.stringMatching(
				/^text contract: apps\/web\/src\/forms\.css:3: \/@fs\/x is no root path/
			)
		]);
	});

	it('names what it does not read after every run', () => {
		expect(summary(checkout(), []).split('\n')).toEqual([
			'6 workspaces, 0 files read',
			'Rules 5 and 6 do not read:',
			'- paths computed at run time',
			'- a literal joined to the working directory or to a base other than the module',
			'- Markdown and MDX',
			'- JSON other than manifests, TypeScript project files and registry configs',
			'Rule 8 refuses the literal --show-toplevel outside packages/tooling/src/git-context.ts and does not read:',
			'- an upward search for a marker such as .git or a lockfile',
			'- another Git flag that names the checkout, such as --git-common-dir',
			'- a path built from the working directory'
		]);
	});
});

describe('rule 8: a workspace does not find the checkout', () => {
	const toplevel = [
		"import { spawnSync } from 'node:child_process';",
		"export const root = spawnSync('git', ['rev-parse', '--show-toplevel']);"
	].join('\n');

	it('fails a workspace file that asks Git for the checkout', () => {
		expect(problemsOf(checkout(STARTER, { 'packages/ui/src/root.ts': toplevel }))).toEqual([
			'rule 8: packages/ui/src/root.ts:2 names --show-toplevel; a workspace takes a directory outside it from its caller'
		]);
	});

	it('passes the Git context of tooling and a file of the root', () => {
		expect(
			problemsOf(
				checkout(STARTER, {
					'packages/tooling/src/git-context.ts': toplevel,
					'scripts/template-setup.ts': toplevel
				})
			)
		).toEqual([]);
	});
});

describe('rule 6: every package specifier is declared by its workspace', () => {
	const packagesOf = (files: Record<string, string>, tree = STARTER) =>
		packageProblems(sources(checkout(tree, files))).problems;

	it('judges a quoted stylesheet directive by the manifest alone', () => {
		const sheet = { 'apps/web/src/marker.css': "@import '@repo/brand/marker.css';\n" };
		expect(packagesOf(sheet)).toEqual([
			'rule 6: apps/web/src/marker.css:1 imports @repo/brand/marker.css, and @repo/web declares no @repo/brand'
		]);
		expect(packagesOf(sheet, withDependencies('@repo/web', linked('@repo/brand')))).toEqual([]);
	});

	it('fails a package of the root, an undeclared package, a type-only import and an unread test', () => {
		expect(
			packagesOf({
				'packages/ui/src/a.ts': "import { mode } from 'esm-env';",
				'packages/backend/convex/b.ts': "import { nothing } from 'left-pad';",
				'packages/emails/src/c.ts': "import type { Readable } from 'mdast';",
				'packages/product-config/src/d.test.ts': "import { faker } from '@faker-js/faker';"
			})
		).toEqual([
			'rule 6: packages/ui/src/a.ts:1 imports esm-env, and @repo/ui declares no esm-env',
			'rule 6: packages/backend/convex/b.ts:1 imports left-pad, and @repo/backend declares no left-pad',
			'rule 6: packages/emails/src/c.ts:1 imports mdast, and @repo/emails declares no mdast',
			'rule 6: packages/product-config/src/d.test.ts:1 imports @faker-js/faker, and @repo/product-config declares no @faker-js/faker'
		]);
	});

	it('reads the package directives of stylesheets and style blocks', () => {
		expect(
			packagesOf({
				'apps/web/src/routes/layout.css': [
					"@import 'tailwindcss' source('..');",
					"@plugin '@tailwindcss/typography';",
					"@reference 'tw-animate-css';",
					"@config './tailwind.config.ts';"
				].join('\n'),
				'apps/web/src/lib/card.svelte':
					"<div></div>\n<style>\n\t@import 'shadcn-svelte/tailwind.css';\n</style>"
			})
		).toEqual([
			'rule 6: apps/web/src/routes/layout.css:1 imports tailwindcss, and @repo/web declares no tailwindcss',
			'rule 6: apps/web/src/routes/layout.css:2 imports @tailwindcss/typography, and @repo/web declares no @tailwindcss/typography',
			'rule 6: apps/web/src/routes/layout.css:3 imports tw-animate-css, and @repo/web declares no tw-animate-css',
			'rule 6: apps/web/src/lib/card.svelte:3 imports shadcn-svelte/tailwind.css, and @repo/web declares no shadcn-svelte'
		]);
	});

	it('passes a subpath, the own name, an imports entry, Kit, Vite and builtins, and declared types', () => {
		const tree = withDependencies('@repo/web', { '@types/mdx__types': '1.0.0' });
		expect(
			packagesOf(
				{
					'apps/web/src/a.ts': [
						"import { Effect } from '@repo/backend/shared/effect/errors.ts';",
						"import { self } from '@repo/web';",
						"import { types } from '#lib/chat/types.ts';",
						"import { browser } from '$app/env';",
						"import modules from 'virtual:modules';",
						"import { readFileSync } from 'node:fs';",
						"import { $ } from 'bun:test';",
						"import type { MDXProps } from '@mdx/types';"
					].join('\n')
				},
				tree
			)
		).toEqual([]);
	});

	it('passes the Workers runtime module only beside the Cloudflare adapter', () => {
		const files = { 'apps/web/src/a.ts': "const { env } = await import('cloudflare:workers');" };
		expect(packagesOf(files)).toEqual([
			'rule 6: apps/web/src/a.ts:1 imports cloudflare:workers, and @repo/web declares no cloudflare:workers'
		]);
		expect(
			packagesOf(files, withDependencies('@repo/web', { '@sveltejs/adapter-cloudflare': '8.0.2' }))
		).toEqual([]);
	});

	it('applies rules 5 and 6 to every kind of file it reads', () => {
		const tree = checkout(STARTER, {
			'apps/web/src/routes/layout.css':
				"@import 'undeclared-css';\n@source '../../../../packages/backend/convex';",
			'apps/web/src/a.ts': "import 'undeclared-ts';\nimport '../../../packages/backend/x.ts';",
			'packages/ui/src/b.svelte':
				"<script>\nimport 'undeclared-svelte';\nimport '../../backend/y.ts';\n</script>"
		});
		expect(problemsOf(tree)).toEqual([
			'rule 5: apps/web/src/a.ts:2 names ../../../packages/backend/x.ts, which resolves to packages/backend/x.ts in @repo/backend, outside @repo/web',
			'rule 5: apps/web/src/routes/layout.css:2 names ../../../../packages/backend/convex, which resolves to packages/backend/convex in @repo/backend, outside @repo/web',
			'rule 5: packages/ui/src/b.svelte:3 names ../../backend/y.ts, which resolves to packages/backend/y.ts in @repo/backend, outside @repo/ui',
			'rule 6: apps/web/src/a.ts:1 imports undeclared-ts, and @repo/web declares no undeclared-ts',
			'rule 6: apps/web/src/routes/layout.css:1 imports undeclared-css, and @repo/web declares no undeclared-css',
			'rule 6: packages/ui/src/b.svelte:2 imports undeclared-svelte, and @repo/ui declares no undeclared-svelte'
		]);
	});
});

describe('rule 7 and the testing entries', () => {
	it('fails a workspace without a Bun config and one whose key sits under [run]', () => {
		const bunfigs = new Map<'' | `${string}/`, unknown>([
			['', { env: false }],
			...STARTER.map(({ root }) => [root, { env: false }] as const)
		]);
		bunfigs.delete('packages/ui/');
		bunfigs.set('packages/emails/', { run: { env: false } });
		expect(bunfigProblems(checkout(STARTER, {}, bunfigs))).toEqual([
			'rule 7: packages/emails/bunfig.toml holds no env = false on its root object',
			'rule 7: packages/ui/bunfig.toml is missing'
		]);
	});

	it('fails an import of a testing entry outside a suite and passes it in a test', () => {
		expect(
			problemsOf(
				checkout(STARTER, {
					'apps/web/src/a.ts':
						"import { modules } from '@repo/backend/testing/confect/modules.ts';",
					'apps/web/src/a.test.ts':
						"import { modules } from '@repo/backend/testing/confect/modules.ts';"
				})
			)
		).toEqual([
			'testing: apps/web/src/a.ts:1 imports @repo/backend/testing/confect/modules.ts outside a suite'
		]);
	});

	it('resolves an imports entry that names a package, in a workspace and at the root', () => {
		const tree = replaced('@repo/web', (current) => ({
			...current,
			manifest: {
				...current.manifest,
				imports: {
					...current.manifest.imports,
					'#schema': '@repo/backend/testing/confect/_generated/schema.ts',
					'#root-only': 'eslint-plugin-root-only'
				}
			}
		}));
		expect(
			problemsOf(
				checkout(tree, {
					'apps/web/src/a.ts': "import '#schema';\nimport '#root-only';",
					'scripts/report.ts': "import { modules } from '@repo/backend/testing/confect/modules.ts';"
				})
			)
		).toEqual([
			'rule 6: apps/web/src/a.ts:2 imports #root-only, and @repo/web declares no eslint-plugin-root-only',
			'testing: apps/web/src/a.ts:1 imports #schema outside a suite',
			'testing: scripts/report.ts:1 imports @repo/backend/testing/confect/modules.ts outside a suite'
		]);
	});

	it('reads the imports of the root as the runtime does and refuses a root alias it does not read', () => {
		const modules = '@repo/backend/testing/confect/modules.ts';
		const atRoot = (imports: Manifest['imports']): Checkout => {
			const tree = checkout(STARTER, {
				'scripts/fixture.ts': "import '#fx';",
				'scripts/fixture.test.ts': "import '#fx';"
			});
			return { ...tree, manifest: { ...tree.manifest, imports } };
		};
		const outside = 'testing: scripts/fixture.ts:1 imports #fx outside a suite';
		const unread = (form: string) =>
			`testing: scripts/fixture.ts:1 names #fx through the imports entry #fx of package.json, whose ${form} target the testing rule does not read`;
		expect(problemsOf(atRoot({ '#fx': modules }))).toEqual([outside]);
		expect(problemsOf(atRoot({ '#*': './scripts/*', '#fx': modules }))).toEqual([outside]);
		expect(problemsOf(atRoot({ '#fx': { default: modules } }))).toEqual([unread('conditional')]);
		expect(problemsOf(atRoot({ '#*': './scripts/*', '#fx': { default: modules } }))).toEqual([
			unread('conditional')
		]);
		expect(problemsOf(atRoot({ '#fx': [modules] }))).toEqual([unread('array')]);
	});
});

describe('the registry configs', () => {
	const registry = (files: Readonly<Record<string, string>>) =>
		registryProblems(checkout(STARTER, { 'apps/web/src/routes/layout.css': '', ...files }));

	it('passes the stylesheet of the UI and one from emails to the UI', () => {
		expect(registry({})).toEqual([]);
	});

	it('fails a stylesheet of the app named from the UI or from emails', () => {
		expect(
			registry({
				'packages/ui/components.json': registryConfig('../../apps/web/src/routes/layout.css'),
				'packages/emails/components.json': registryConfig('../../apps/web/src/routes/layout.css')
			})
		).toEqual([
			'registry: packages/ui/components.json names ../../apps/web/src/routes/layout.css, a stylesheet of web, over no allowed edge from ui',
			'registry: packages/emails/components.json names ../../apps/web/src/routes/layout.css, a stylesheet of web, over no allowed edge from emails'
		]);
	});

	it('fails a relative alias into the app or to a directory the checkout does not hold', () => {
		expect(
			registry({
				'apps/web/src/lib/components/ui/button.svelte': '',
				'packages/emails/components.json': registryConfig(
					'../ui/src/components/ui/primitives.css',
					{
						ui: '../../apps/web/src/lib/components/ui',
						components: './src/missing'
					}
				)
			})
		).toEqual([
			'registry: packages/emails/components.json aliases ui to ../../apps/web/src/lib/components/ui, a directory of web, over no allowed edge from emails',
			'registry: packages/emails/components.json aliases components to ./src/missing, which the checkout does not hold'
		]);
	});

	it('fails a components.json at the root and one in apps/', () => {
		expect(
			registry({
				'components.json': registryConfig('apps/web/src/routes/layout.css'),
				'apps/components.json': registryConfig('web/src/routes/layout.css')
			})
		).toEqual([
			'registry: components.json is a components.json outside packages/emails/components.json and packages/ui/components.json',
			'registry: apps/components.json is a components.json outside packages/emails/components.json and packages/ui/components.json'
		]);
	});
});
