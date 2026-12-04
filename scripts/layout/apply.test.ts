import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
	BASE_TABLE,
	createMoveTable,
	type StarterWorkspace
} from '../../.agents/skills/upstream-sync/layout/v3.ts';
import {
	fileReferences,
	trackedPaths
} from '../../.agents/skills/upstream-sync/scripts/layout-mapper.ts';
import { WORKSPACE_CHECK_LAYOUT } from '../__fixtures__/static-checks/workspace-layout.ts';
import { apply, PartialTree } from './apply.ts';
import { layoutDifferences, layoutPaths } from './checkout-layout.ts';
import { unservedAliases, verifyImports } from './exports.ts';
import { sparseProblems } from './graph.ts';
import {
	INSTALL_HOOKS,
	installHookProblems,
	moveScript,
	ownerProblems,
	pinProblems,
	sorted,
	testsSetDevDependencies
} from './manifests.ts';
import { editedText, verifySpecifiers } from './mapper-steps.ts';
import { globImage, imageLiterals } from './policy.ts';
import { OWNERS } from './owners.ts';
import { I18N_SCAN_IMAGE, i18nScanProblems } from './path-literals.ts';
import { pathSetProblems } from './path-set-check.ts';
import { outputProblems } from './projects.ts';
import { pathReferences, referenceProblems } from './references.ts';
import {
	applyEdits,
	REPLACEMENTS,
	withPathLiteralEdits,
	replacementProblems,
	staleReplacements
} from './replacements.ts';
import {
	importsProblems,
	StaleInput,
	withReadExports,
	type Inputs,
	type KeptAlias,
	type Manifest
} from './run.ts';
import { INPUTS, STEPS } from './steps.ts';
import { filterProblems, pathFilters } from './workflows.ts';

const checkout = fileURLToPath(new URL('../..', import.meta.url));
const read = (path: string) => readFileSync(join(checkout, path), 'utf8');
const rootManifest = (): Manifest => JSON.parse(read('package.json'));
const flat = { flatPaths: trackedPaths(checkout), table: BASE_TABLE };
const noScript = () => undefined;

describe('the install hooks of the workspace manifests', () => {
	it('names the four install hooks and passes the creator with prepack and the root with its hooks', () => {
		expect(INSTALL_HOOKS).toEqual(['preinstall', 'install', 'postinstall', 'prepare']);
		expect(
			installHookProblems(
				new Map<StarterWorkspace, Manifest>([
					[
						'root',
						{ name: 'saas-starter', scripts: { prepare: 'husky', postinstall: 'bun run codegen' } }
					],
					[
						'create-saas-starter',
						{ name: 'create-saas-starter', scripts: { prepack: 'bun run build' } }
					]
				])
			)
		).toEqual([]);
	});

	it('fails each install hook in a member manifest', () => {
		const members = ['ui', 'emails', 'tooling', 'backend'] as const;
		expect(
			installHookProblems(
				new Map<StarterWorkspace, Manifest>(
					INSTALL_HOOKS.map((hook, index) => [
						members[index]!,
						{ name: members[index]!, scripts: { [hook]: 'bun run build' } }
					])
				)
			)
		).toEqual([
			'packages/ui/package.json declares the install hook preinstall',
			'packages/emails/package.json declares the install hook install',
			'packages/tooling/package.json declares the install hook postinstall',
			'packages/backend/package.json declares the install hook prepare'
		]);
	});
});

describe('the stylesheet reader', () => {
	const refs = (path: string, text: string) =>
		fileReferences(path, text).map(({ text: literal, kind, line }) => [literal, kind, line]);

	it('reads a directive after source globs and skips one in a comment', () => {
		const css = [
			"@source not './**/*.test.ts';",
			"@source not '../test/**';",
			"/* @import 'commented-out'; */",
			"@plugin '@tailwindcss/typography';",
			"@import '@repo/ui/primitives.css';",
			".a { background: url('./bg.png'); }"
		].join('\n');
		expect(refs('apps/web/src/routes/layout.css', css)).toEqual([
			['./**/*.test.ts', 'source', 1],
			['../test/**', 'source', 2],
			['@tailwindcss/typography', 'style', 4],
			['@repo/ui/primitives.css', 'style', 5],
			['./bg.png', 'url', 6]
		]);
	});

	it('reads both scripts and the style of a component with generics', () => {
		const svelte = [
			'<script lang="ts" module>',
			"\timport { a } from './a.ts';",
			'</script>',
			'<script lang="ts" generics="Props extends Record<string, unknown>">',
			"\timport { b } from './b.ts';",
			'</script>',
			'<style>',
			"\t@reference '@repo/ui/primitives.css';",
			'\t/* @import "hidden.css"; */',
			'</style>'
		].join('\n');
		expect(refs('apps/web/src/C.svelte', svelte)).toEqual([
			['@repo/ui/primitives.css', 'style', 8],
			['./a.ts', 'module', 2],
			['./b.ts', 'module', 5]
		]);
	});

	it('reads the script after a generics value whose template type holds a closing bracket', () => {
		const svelte = [
			'<script lang="ts" generics="Key extends `${string}>`">',
			"\timport { b } from './b.ts';",
			'</script>'
		].join('\n');
		expect(refs('apps/web/src/C.svelte', svelte)).toEqual([['./b.ts', 'module', 2]]);
	});

	it('stops on a stylesheet it cannot parse', () => {
		expect(() => fileReferences('apps/web/src/a.css', '.a { color: red;')).toThrow();
	});
});

describe('reads across workspaces', () => {
	const read =
		"const file = fileURLToPath(import.meta.resolve('@repo/backend/convex/schema.ts'));\n";

	it('reads a resolved file as a module specifier in both readers', () => {
		expect(fileReferences('apps/web/a.ts', read).map(({ text, kind }) => [text, kind])).toEqual([
			['@repo/backend/convex/schema.ts', 'module']
		]);
	});

	it('adds an entry for each read, under ./testing/ for a suite, and refuses a foreign path', () => {
		const entries = new Map([['backend', { './convex/a.ts': './convex/a.ts' }]] as const);
		expect(
			withReadExports(entries, [
				{ owner: 'backend', path: 'packages/backend/.env-convex.schema', suite: true },
				{ owner: 'tooling', path: 'packages/tooling/src/windows-job-runner.ps1', suite: false }
			])
		).toEqual(
			new Map([
				[
					'backend',
					{
						'./convex/a.ts': './convex/a.ts',
						'./testing/.env-convex.schema': './.env-convex.schema'
					}
				],
				['tooling', { './src/windows-job-runner.ps1': './src/windows-job-runner.ps1' }]
			])
		);
		expect(() =>
			withReadExports(new Map(), [{ owner: 'ui', path: 'apps/web/src/a.ts', suite: false }])
		).toThrow('apps/web/src/a.ts lies outside ui');
	});

	it('appends path edits to a replacement of either form and adds the others', () => {
		const pair = ['a', 'b'] as const;
		const merged = withPathLiteralEdits(
			[
				{ from: 'x.ts', sha256: '1', content: [['c', 'd']] },
				{ from: 'y.ts', sha256: '2', content: { image: 'literals', edits: [] } }
			],
			{
				'x.ts': { sha256: '1', edits: [pair] },
				'y.ts': { sha256: '2', edits: [pair] },
				'z.ts': { sha256: '3', edits: [pair] }
			}
		);
		expect(merged).toEqual([
			{ from: 'x.ts', sha256: '1', content: [['c', 'd'], pair] },
			{ from: 'y.ts', sha256: '2', content: { image: 'literals', edits: [pair] } },
			{ from: 'z.ts', sha256: '3', content: [pair] }
		]);
		expect(() =>
			withPathLiteralEdits([{ from: 'x.ts', sha256: '1', content: [] }], {
				'x.ts': { sha256: '9', edits: [pair] }
			})
		).toThrow('x.ts is bound to two hashes');
		expect(() =>
			withPathLiteralEdits([{ from: 'x.ts', sha256: '1', content: 'whole' }], {
				'x.ts': { sha256: '1', edits: [pair] }
			})
		).toThrow('x.ts is replaced whole and takes no path edit');
	});
});

describe('pathSetProblems', () => {
	it('matches each removal of a path set with the manifest that owners.ts places it in', () => {
		expect(pathSetProblems(OWNERS)).toEqual([]);
		const scripts = { ...OWNERS.scripts, 'test:upstream-report': 'web' } as const;
		const dependencies = { ...OWNERS.dependencies, 'strip-ansi': ['web'] } as const;
		expect(pathSetProblems({ ...OWNERS, scripts, dependencies })).toEqual([
			'the tests set of scripts/path-sets.ts for the root package.json removes the scripts [check:created-project, check:reduced-export, test:upstream-report], and owners.ts places [check:created-project, check:reduced-export] there',
			'the tests set of scripts/path-sets.ts for the root package.json removes the devDependencies [@confect/core, @tailwindcss/oxide, strip-ansi, svelte-streamdown, tinyglobby, yaml], and owners.ts places [tinyglobby] there',
			'the tests set of scripts/path-sets.ts for apps/web/package.json removes the scripts [check:docs-fixture, test:e2e, test:e2e:headed, test:properties], and owners.ts places [check:docs-fixture, test:e2e, test:e2e:headed, test:properties, test:upstream-report] there',
			'the tests set of scripts/path-sets.ts for apps/web/package.json removes the devDependencies [@antithesishq/bombadil, @axe-core/playwright, @confect/core, @confect/server, @sentry/core, convex-test, dom-accessibility-api, miniflare], and owners.ts places [@antithesishq/bombadil, @axe-core/playwright, @sentry/core, dom-accessibility-api, miniflare, strip-ansi] there'
		]);
		const backendOnly = { ...OWNERS.dependencies, 'convex-test': ['backend'] } as const;
		expect(pathSetProblems({ ...OWNERS, dependencies: backendOnly })).toEqual([
			'the tests set of scripts/path-sets.ts for apps/web/package.json removes the devDependencies [@antithesishq/bombadil, @axe-core/playwright, @confect/core, @confect/server, @sentry/core, convex-test, dom-accessibility-api, miniflare], and owners.ts places [@antithesishq/bombadil, @axe-core/playwright, @sentry/core, dom-accessibility-api, miniflare] there'
		]);
	});
});

describe('ownerProblems', () => {
	it('places every dependency and script of the root manifest', () => {
		expect(ownerProblems(rootManifest())).toEqual([]);
	});

	it('names a root dependency that owners.ts gives no owner', () => {
		const manifest = rootManifest();
		manifest.dependencies = { ...manifest.dependencies, 'left-pad': '1.3.0' };
		expect(ownerProblems(manifest)).toEqual([
			'left-pad is a dependency of the root manifest without an owner in scripts/layout/owners.ts'
		]);
	});

	it('names an owner entry whose dependency the root manifest dropped', () => {
		const manifest = rootManifest();
		const { svix: _dropped, ...dependencies } = manifest.dependencies ?? {};
		manifest.dependencies = dependencies;
		expect(ownerProblems(manifest)).toEqual([
			'scripts/layout/owners.ts names svix, which the root manifest does not declare'
		]);
	});

	it('names a section override for a dependency its workspace does not declare', () => {
		const sections = { ...OWNERS.sections, ui: { atmn: 'devDependencies' } } as const;
		expect(ownerProblems(rootManifest(), { ...OWNERS, sections })).toEqual([
			'scripts/layout/owners.ts gives atmn a section in ui, which does not declare it'
		]);
	});

	it('names a root script that owners.ts gives no owner', () => {
		const manifest = rootManifest();
		manifest.scripts = { ...manifest.scripts, 'check:new': 'bun scripts/new.ts' };
		expect(ownerProblems(manifest)).toEqual([
			'check:new is a script of the root manifest without an owner in scripts/layout/owners.ts'
		]);
	});
});

describe('ownerProblems for sections and replaced scripts', () => {
	it('names a dependency in a section the generator does not place', () => {
		const manifest = rootManifest();
		manifest.optionalDependencies = { fsevents: '2.3.3' };
		expect(ownerProblems(manifest)).toContain(
			'fsevents is a dependency in optionalDependencies of the root manifest, which scripts/layout/manifests.ts does not place'
		);
	});

	it('names a dependency that two sections declare', () => {
		const manifest = rootManifest();
		manifest.devDependencies = { ...manifest.devDependencies, svix: manifest.dependencies!.svix! };
		expect(ownerProblems(manifest)).toContain(
			'svix stands in dependencies and devDependencies of the root manifest'
		);
	});

	it('names a replaced root script whose flat body changed', () => {
		const manifest = rootManifest();
		manifest.scripts = {
			...manifest.scripts,
			postinstall: `${manifest.scripts!.postinstall} && true`
		};
		expect(ownerProblems(manifest)).toEqual([
			'The root script postinstall differs from the flat body its replacement in scripts/layout/owners.ts was written against'
		]);
	});

	it('names a flat body that changed under a script the generator supplies for a workspace', () => {
		const manifest = rootManifest();
		const scripts = manifest.scripts!;
		manifest.scripts = {
			...scripts,
			lint: `${scripts.lint} && true`,
			'lint:convex': `${scripts['lint:convex']} && true`,
			knip: `${scripts.knip} && true`
		};
		expect(ownerProblems(manifest)).toEqual(
			['lint', 'knip', 'lint:convex'].map(
				(name) =>
					`The root script ${name} differs from the flat body its replacement in scripts/layout/owners.ts was written against`
			)
		);
	});
});

describe('pinProblems', () => {
	it('names a pin of a tracked workspace manifest that differs from the root version', () => {
		const plugin = 'packages/eslint-plugin/package.json';
		const pinned: Manifest = JSON.parse(read(plugin));
		pinned.devDependencies = { ...pinned.devDependencies, vitest: '0.0.1' };
		const run = {
			...flat,
			flatManifest: rootManifest(),
			flatFile: (path: string) => (path === plugin ? JSON.stringify(pinned) : read(path)),
			rewrites: [],
			inputs: INPUTS
		};
		expect(pinProblems(run)).toEqual([
			`${plugin} pins vitest at 0.0.1, and the root manifest at ${rootManifest().devDependencies!.vitest}`
		]);
		expect(pinProblems({ ...run, flatFile: read })).toEqual([]);
	});

	it('names a differing pin in optionalDependencies', () => {
		const plugin = 'packages/eslint-plugin/package.json';
		const pinned: Manifest = {
			...JSON.parse(read(plugin)),
			optionalDependencies: { vitest: '0.0.1' }
		};
		const run = {
			...flat,
			flatManifest: rootManifest(),
			flatFile: (path: string) => (path === plugin ? JSON.stringify(pinned) : read(path)),
			rewrites: [],
			inputs: INPUTS
		};
		expect(pinProblems(run)).toEqual([
			`${plugin} pins vitest at 0.0.1, and the root manifest at ${rootManifest().devDependencies!.vitest}`
		]);
	});
});

describe('importsProblems', () => {
	it('names an exact entry, a conditional value and two overlapping wildcards', () => {
		const imports = {
			'#lib/*': './src/lib/*',
			'#lib/ui/*': './src/ui/*',
			'#exact': './src/exact.ts'
		};
		expect(importsProblems({ imports })).toEqual([
			'The imports entry #exact is no wildcard pair of a directory',
			'The imports entries #lib/* and #lib/ui/* overlap'
		]);
		const conditional = { '#env/*': { node: './node/*', default: './web/*' } };
		expect(importsProblems({ imports: conditional } as unknown as Manifest)).toEqual([
			'The imports entry #env/* has a conditional value'
		]);
	});

	it('reads the flat imports map without a problem', () => {
		expect(importsProblems(rootManifest())).toEqual([]);
	});
});

describe('outputProblems', () => {
	let directory: string | undefined;
	afterEach(() => {
		if (directory) rmSync(directory, { recursive: true, force: true });
		directory = undefined;
	});
	const runOn = (checkout: string, inputs: Inputs) => ({
		...flat,
		checkout,
		flatFile: read,
		inputs
	});

	it('names a project file that a tracked file of other content occupies, and accepts an equal one', () => {
		const path = 'packages/eslint-plugin/bunfig.toml';
		const differs = { ...INPUTS, projectFiles: [{ path, text: 'env = true\n' }] };
		expect(outputProblems(runOn(checkout, differs))).toEqual([
			`${path} is a project file of the generator, and the tracked ${path} lands there with other content`
		]);
		const equal = { ...INPUTS, projectFiles: [{ path, text: read(path) }] };
		expect(outputProblems(runOn(checkout, equal))).toEqual([]);
	});

	it('names a flat path that moves onto a path the flat tree tracks', () => {
		const from = 'src/routes/+layout.svelte';
		const to = flat.table.place(from)!.to!;
		const run = { ...runOn(checkout, INPUTS), flatPaths: [...flat.flatPaths, to] };
		expect(outputProblems(run)).toContain(`${from} moves onto ${to}, which the flat tree tracks`);
		expect(outputProblems(runOn(checkout, INPUTS))).toEqual([]);
	});

	it('names an untracked or ignored file at an output path', () => {
		directory = mkdtempSync(join(tmpdir(), 'layout-outputs-'));
		mkdirSync(join(directory, 'apps/web'), { recursive: true });
		writeFileSync(join(directory, 'apps/web/package.json'), '{}');
		expect(outputProblems(runOn(directory, { ...INPUTS, projectFiles: [] }))).toEqual([
			'apps/web/package.json is an output of the move, and an untracked or ignored file holds it'
		]);
	});
});

describe('editedText', () => {
	const text = "import type { A } from '#lib/x.js'; import type { B } from '#lib/x.js';\n";
	const offsets = [...text.matchAll(/'#lib\/x\.js'/g)].map((match) => match.index);

	it('rewrites two equal specifiers on one line, each at its own literal', () => {
		const edits = offsets.map((literalOffset) => ({
			file: 'a.ts',
			literalOffset,
			from: '#lib/x.js',
			to: './x.js'
		}));
		expect(editedText('a.ts', text, edits)).toEqual({
			text: "import type { A } from './x.js'; import type { B } from './x.js';\n",
			problems: []
		});
	});

	it('names a planned rewrite that finds no literal at its offset', () => {
		const edit = { file: 'a.ts', literalOffset: 3, from: '#lib/x.js', to: './x.js' };
		expect(editedText('a.ts', text, [edit]).problems).toEqual([
			'a.ts: no literal #lib/x.js at offset 3'
		]);
	});
});

describe('staleReplacements', () => {
	it('accepts the flat files the replacements were written against', () => {
		expect(staleReplacements(read)).toEqual([]);
	});

	it('names a flat file that changed since its replacement was written', () => {
		expect(
			staleReplacements((path) => (path === 'tsconfig.json' ? `${read(path)}\n` : read(path)))
		).toEqual([
			'tsconfig.json changed since its replacement in scripts/layout/replacements.ts was written; rewrite the replacement against the new file and record its SHA-256'
		]);
	});
});

describe('replacementProblems', () => {
	const projection = { flatFile: read, table: BASE_TABLE, rewrites: [] };

	it('names a literal edit that the projected text does not hold, before any step runs', () => {
		const sha256 = createHash('sha256').update(read('.env-convex.schema')).digest('hex');
		expect(
			replacementProblems(projection, [
				{ from: '.env-convex.schema', sha256, content: [['@absent-directive', '@other']] }
			])
		).toEqual(['packages/backend/.env-convex.schema holds @absent-directive nowhere, not once']);
	});

	it('inserts the replacement text literally', () => {
		expect(applyEdits('file.ts', "const a = 'x';", [["'x'", "'$&$1'"]])).toEqual({
			text: "const a = '$&$1';",
			problems: []
		});
	});
});

describe('the app stylesheet', () => {
	it('imports the primitives of @repo/ui through their literal export', () => {
		const layout = REPLACEMENTS.find(({ from }) => from === 'src/routes/layout.css');
		const edits =
			typeof layout?.content === 'object' && !('image' in layout.content) ? layout.content : [];
		const { text } = applyEdits(
			'apps/web/src/routes/layout.css',
			read('src/routes/layout.css'),
			edits
		);
		expect(text).toContain("@import '@repo/ui/primitives.css';");
		expect(text).not.toContain('../lib/components/ui/primitives.css');
	});
});

describe('sorted', () => {
	it('orders keys by code unit, whatever the host collation', () => {
		expect(Object.keys(sorted({ 'ä.ts': '1', 'z.ts': '1', 'a.ts': '1' }))).toEqual([
			'a.ts',
			'z.ts',
			'ä.ts'
		]);
	});
});

describe('layoutDifferences', () => {
	const paths = ['packages/backend/shared/effect/errors.ts', 'apps/web/src/app.html'];

	it('names a written layout whose owner differs on an invented path of the parity suite alone', () => {
		const invented = 'apps/web/src/lib/effect/probe.ts';
		const written = {
			...WORKSPACE_CHECK_LAYOUT,
			ownerOf: (path: string) =>
				path === invented ? 'backend' : WORKSPACE_CHECK_LAYOUT.ownerOf(path)
		};
		const compared = layoutPaths({ ...flat, inputs: INPUTS });
		expect(compared).toContain(invented);
		expect(layoutDifferences(WORKSPACE_CHECK_LAYOUT, written, compared)).toEqual([
			`WORKSPACE_CHECK_LAYOUT.ownerOf differs for ${invented}`
		]);
	});

	it('names a written layout whose backend lost a source directory', () => {
		const written = {
			...WORKSPACE_CHECK_LAYOUT,
			owners: {
				...WORKSPACE_CHECK_LAYOUT.owners,
				backend: { ...WORKSPACE_CHECK_LAYOUT.owners.backend, sources: ['confect/'] }
			}
		};
		expect(layoutDifferences(WORKSPACE_CHECK_LAYOUT, written, paths)).toEqual([
			'WORKSPACE_CHECK_LAYOUT.owners.backend.sources.1 is undefined',
			'WORKSPACE_CHECK_LAYOUT.owners.backend.sources.2 is undefined',
			'WORKSPACE_CHECK_LAYOUT.owners.backend.sources.3 is undefined'
		]);
	});
});

describe('verifySpecifiers', () => {
	it('names a planned rewrite whose literal the flat text of the moved file does not hold', () => {
		const from = flat.flatPaths.find((path) => /^src\/routes\/.+\.ts$/.test(path))!;
		const to = flat.table.place(from)!.to!;
		const rewrite = {
			file: to,
			owner: 'web',
			line: 1,
			literalOffset: 18,
			specifier: './c',
			next: './d',
			target: to,
			targetOwner: 'web'
		} as const;
		const run = { ...flat, flatFile: () => "import { b } from './b';\n", rewrites: [rewrite] };
		expect(() => verifySpecifiers(run)).toThrow(
			new StaleInput(`${to}: no literal ./c at offset 18`)
		);
		expect(() =>
			verifySpecifiers({ ...run, rewrites: [{ ...rewrite, specifier: './b' }] })
		).not.toThrow();
	});
});

describe('verifyImports', () => {
	it('names a kept prefix that no imports map can serve', () => {
		const entry = { owner: 'ui', prefix: '$ui/', key: '#ui/', root: 'packages/ui/src' };
		expect(() => verifyImports({ aliasEntries: [entry], keptAliases: [] })).toThrow(
			new StaleInput('The mapper keeps $ui/ in ui, which no imports map can serve')
		);
		expect(() =>
			verifyImports({ aliasEntries: [{ ...entry, prefix: '#ui/' }], keptAliases: [] })
		).not.toThrow();
	});
});

describe('unservedAliases', () => {
	const kept: KeptAlias = {
		owner: 'emails',
		prefix: '#lib/',
		specifier: '#lib/emails/templates/types.js',
		flatTarget: 'src/lib/emails/templates/types.ts',
		target: 'packages/emails/src/templates/types.ts'
	};

	it('accepts a kept alias import that an imports entry of its workspace resolves', () => {
		expect(unservedAliases(new Map([['emails', { '#lib/emails/*': './src/*' }]]), [kept])).toEqual(
			[]
		);
	});

	it('names a kept alias import that resolves under no written entry', () => {
		expect(unservedAliases(new Map([['emails', { '#lib/*': './src/*' }]]), [kept])).toEqual([
			'emails: #lib/emails/templates/types.js resolves to packages/emails/src/templates/types.ts under no imports entry'
		]);
	});
});

describe('moveScript', () => {
	it('names a moved path relative to the workspace the script moves to', () => {
		expect(
			moveScript(
				flat,
				'tsc -p src/lib/convex/tsconfig.json --noEmit',
				'backend',
				noScript,
				() => {}
			)
		).toBe('tsc -p convex/tsconfig.json --noEmit');
	});

	it('runs a script that another workspace owns through --filter', () => {
		const owner = (name: string) => (name === 'generate:content' ? 'backend' : 'web');
		expect(
			moveScript(flat, 'bun run generate:content && vitest --run', 'web', owner, () => {})
		).toBe('bun run --filter @repo/backend generate:content && vitest --run');
	});

	it('keeps a script that a --cwd command names in its own workspace', () => {
		expect(
			moveScript(
				flat,
				'bun run --cwd packages/create-saas-starter build',
				'create-saas-starter',
				() => 'web',
				() => {}
			)
		).toBe('bun run build');
	});

	it('reports a path that leaves the workspace', () => {
		const warnings: string[] = [];
		expect(
			moveScript(flat, 'prettier --write src/i18n/*.json', 'web', noScript, (line) =>
				warnings.push(line)
			)
		).toBe('prettier --write ../../packages/product-config/src/i18n/*.json');
		expect(warnings).toEqual([
			'web script reads ../../packages/product-config/src/i18n/*.json outside its workspace'
		]);
	});
});

describe('moveScript refusals', () => {
	const owner = (name: string) => (name === 'generate:content' ? 'backend' : 'web');
	const move = (body: string) => () => moveScript(flat, body, 'web', owner, () => {});

	it('leaves text in a quoted argument of another command', () => {
		expect(move("printf '%s' 'bun run generate:content'")()).toBe(
			"printf '%s' 'bun run generate:content'"
		);
		expect(move("printf '%s' 'bun run --cwd . generate:content'")()).toBe(
			"printf '%s' 'bun run --cwd . generate:content'"
		);
	});

	it('routes a nested run whose options it reads, and stops on an option it does not read', () => {
		expect(move('bun run --silent generate:content && vitest --run')()).toBe(
			'bun run --filter @repo/backend --silent generate:content && vitest --run'
		);
		expect(move('bun run --watch generate:content')).toThrow(
			'It runs generate:content with the option --watch, which scripts/layout/manifests.ts does not read'
		);
	});

	it('routes a nested run with each owner-neutral option of bun run, in both value spellings', () => {
		const routed = (options: string) =>
			`bun run --filter @repo/backend ${options} generate:content && vitest --run`;
		for (const options of [
			'--silent',
			'-b',
			'--bun',
			'--if-present',
			'--elide-lines=5',
			'--elide-lines 5'
		]) {
			expect(move(`bun run ${options} generate:content && vitest --run`)()).toBe(routed(options));
		}
		expect(move('bun run --silent --elide-lines 5 generate:content')()).toBe(
			'bun run --filter @repo/backend --silent --elide-lines 5 generate:content'
		);
	});

	it('reads --cwd as the owner of a nested run and keeps it where no owner is established', () => {
		for (const cwd of ['--cwd .', '--cwd=.', '--cwd ./']) {
			expect(move(`bun run ${cwd} generate:content`)()).toBe(
				'bun run --filter @repo/backend generate:content'
			);
			expect(move(`bun run ${cwd} lint`)()).toBe(`bun run ${cwd} lint`);
			expect(move(`bun run ${cwd} unknown:script`)()).toBe(`bun run ${cwd} unknown:script`);
		}
		expect(
			moveScript(
				flat,
				'bun run --cwd=packages/create-saas-starter --silent build',
				'create-saas-starter',
				() => 'web',
				() => {}
			)
		).toBe('bun run --silent build');
		expect(moveScript(flat, 'bun run --cwd . generate:content', 'root', owner, () => {})).toBe(
			'bun run --filter @repo/backend generate:content'
		);
	});

	it('stops on every other option of bun run, with or without a value, and names it', () => {
		const refusals: Array<[string, string]> = [
			['--filter @repo/backend', '--filter'],
			['--filter=@repo/backend', '--filter'],
			['-F @repo/backend', '-F'],
			['--workspaces', '--workspaces'],
			['--shell system', '--shell'],
			['--shell=system', '--shell'],
			['--env-file .env.test', '--env-file'],
			['-r ./setup.ts', '-r'],
			['--hot', '--hot'],
			['--config=bunfig.toml', '--config']
		];
		for (const [options, flag] of refusals) {
			expect(move(`bun run ${options} generate:content`)).toThrow(
				`It runs generate:content with the option ${flag}, which scripts/layout/manifests.ts does not read`
			);
		}
		expect(move('bun run --cwd src/lib generate:content')).toThrow(
			'It runs generate:content in src/lib, which is no workspace after the move'
		);
		expect(move('bun run --cwd . --cwd . generate:content')).toThrow(
			'It runs generate:content with --cwd twice'
		);
	});

	it('stops on a quoted script name, a quoted path, a deleted path and a glob of two owners', () => {
		expect(move('bun run "generate:content"')).toThrow(
			'It runs the quoted script name "generate:content"'
		);
		expect(move('tsc -p "src/lib/convex/tsconfig.json"')).toThrow(
			'It names the quoted path src/lib/convex/tsconfig.json'
		);
		expect(move('tsc "--project=src/lib/convex/tsconfig.json"')).toThrow(
			'It names the quoted path --project=src/lib/convex/tsconfig.json'
		);
		expect(move('bun scripts/layout/apply.ts')).toThrow(
			'It names scripts/layout/apply.ts, which the move deletes'
		);
		expect(move('prettier --check src/**/*.ts')).toThrow(
			'It names src/**/*.ts, whose files the move sends to more than one place'
		);
	});
});

describe('apply on an invented flat tree', () => {
	let directory: string | undefined;
	afterEach(() => {
		if (directory) rmSync(directory, { recursive: true, force: true });
		directory = undefined;
	});
	const inputs: Inputs = {
		owners: {
			dependencies: {},
			peers: {},
			sections: {},
			scripts: {},
			newScripts: {},
			replacedRootScripts: {}
		},
		projectFiles: [],
		replacements: [],
		repositoryChecks: false
	};
	const flatTree = (files: Record<string, string>) => {
		directory = mkdtempSync(join(tmpdir(), 'layout-apply-'));
		const git = (...args: string[]) =>
			spawnSync('git', args, { cwd: directory, encoding: 'utf8' }).status;
		expect(git('init', '--quiet')).toBe(0);
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(directory, path)), { recursive: true });
			writeFileSync(join(directory, path), text);
		}
		expect(git('add', '--all')).toBe(0);
		expect(git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'flat')).toBe(0);
		return directory;
	};
	const tree = {
		'package.json': `${JSON.stringify({ name: 'fixture', imports: { '#lib/*': './src/lib/*' } })}\n`,
		'.prettierrc': `${JSON.stringify({ useTabs: true, singleQuote: true, printWidth: 100 })}\n`,
		'src/lib/chat/core/types.ts': 'export type A = 1;\nexport type B = 2;\n',
		'src/lib/layout-review/index.js/index.ts': 'export const x = 1;\n',
		'src/routes/page.ts': [
			"import type { A } from '#lib/chat/core/types.js'; import type { B } from '#lib/chat/core/types.js';",
			"import { x } from '#lib/layout-review/index.js/index.js';",
			''
		].join('\n')
	};

	it('moves the tree, rewrites both equal specifiers of a line, formats it and writes one entry per target', async () => {
		const root = flatTree(tree);
		await apply(root, () => {}, inputs);
		const at = (path: string) => readFileSync(join(root, path), 'utf8');
		expect(at('apps/web/src/routes/page.ts')).toBe(
			[
				"import type { A } from '@repo/backend/shared/chat/core/types.ts';",
				"import type { B } from '@repo/backend/shared/chat/core/types.ts';",
				"import { x } from '#lib/layout-review/index.js/index.js';",
				''
			].join('\n')
		);
		expect(JSON.parse(at('apps/web/package.json'))).toMatchObject({
			imports: { '#lib/*': './src/lib/*' },
			devDependencies: { '@repo/backend': 'workspace:*' }
		});
		expect(JSON.parse(at('packages/backend/package.json')).exports).toEqual({
			'./shared/chat/core/types.ts': './shared/chat/core/types.ts'
		});
	});

	it('names another workspace through #repo/* in the files a Vite config bundles, and nowhere else', async () => {
		const root = flatTree({
			...tree,
			'vite.config.ts':
				"import { helper } from './src/lib/config-helper.ts';\n\nexport default helper;\n",
			'src/lib/config-helper.ts':
				"import type { A } from '#lib/chat/core/types.js';\n\nexport const helper: A = 1;\n"
		});
		await apply(root, () => {}, inputs);
		const at = (path: string) => readFileSync(join(root, path), 'utf8');
		expect(at('apps/web/src/lib/config-helper.ts')).toContain(
			"import type { A } from '#repo/backend/shared/chat/core/types.ts';"
		);
		expect(at('apps/web/src/routes/page.ts')).toContain(
			"import type { A } from '@repo/backend/shared/chat/core/types.ts';"
		);
		expect(JSON.parse(at('apps/web/package.json')).imports).toEqual({
			'#lib/*': './src/lib/*',
			'#repo/*': '@repo/*'
		});
		expect(JSON.parse(at('packages/backend/package.json')).exports).toEqual({
			'./shared/chat/core/types.ts': './shared/chat/core/types.ts'
		});
	});

	it('stops before the move on an ignored file at an output path', async () => {
		const root = flatTree(tree);
		writeFileSync(join(root, '.git/info/exclude'), 'apps/\n');
		mkdirSync(join(root, 'apps/web'), { recursive: true });
		writeFileSync(join(root, 'apps/web/package.json'), '{"description":"marker"}\n');
		await expect(apply(root, () => {}, inputs)).rejects.toThrow(
			'apps/web/package.json is an output of the move, and an untracked or ignored file holds it'
		);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('stops before the move on an ignored file at an ancestor of an output path', async () => {
		const root = flatTree(tree);
		writeFileSync(join(root, '.git/info/exclude'), 'apps/\n');
		mkdirSync(join(root, 'apps'), { recursive: true });
		writeFileSync(join(root, 'apps/web'), 'marker\n');
		await expect(apply(root, () => {}, inputs)).rejects.toThrow(
			'apps/web holds a file, and outputs of the move need a directory there'
		);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('stops before any write on a tracked path that the ignore rules of the tree ignore, and names it', async () => {
		const root = flatTree({ ...tree, '.gitignore': '*.gen.d.ts\n' });
		writeFileSync(join(root, 'src/lib/env.gen.d.ts'), 'export {};\n');
		spawnSync('git', ['add', '--force', 'src/lib/env.gen.d.ts'], { cwd: root });
		spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'generated'], {
			cwd: root
		});
		const run = apply(root, () => {}, inputs);
		await expect(run).rejects.toThrow(
			'src/lib/env.gen.d.ts is tracked, and the ignore rules of the tree ignore its place apps/web/src/lib/env.gen.d.ts'
		);
		await expect(run).rejects.not.toThrow(PartialTree);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	const stopsBeforeTheMove = async (root: string, run: Promise<unknown>, message: string) => {
		await expect(run).rejects.toThrow(message);
		await expect(run).rejects.toThrow(StaleInput);
		await expect(run).rejects.not.toThrow(PartialTree);
		const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
			cwd: root,
			encoding: 'utf8'
		});
		expect(status.stdout).toBe('');
	};

	it.each([
		[
			'a code span that names a split directory',
			'Shared code lives in `src/lib/`.\n',
			'`src/lib/` names a flat path that the move splits or deletes'
		],
		[
			'a link with a query to a split directory',
			'See [the library](../src/lib/?x=1).\n',
			'the link ../src/lib/?x=1 names src/lib/, which the move splits'
		],
		[
			'a link that spells a moved path with a character reference, beside a plain link to it',
			'See [numeric](../src/routes/page&#46;ts) and [plain](../src/routes/page.ts).\n',
			'the link ../src/routes/page&#46;ts names ../src/routes/page&#46;ts, whose character reference CommonMark decodes before the path is read'
		]
	])('stops before the move on %s and leaves the flat tree as it was', async (_, text, message) => {
		const root = flatTree({ ...tree, 'docs/guide.md': text });
		await stopsBeforeTheMove(
			root,
			apply(root, () => {}, inputs),
			`docs/guide.md:1: ${message}`
		);
	});

	it('stops before the move on a code span that a replacement writes into a document', async () => {
		const flat = 'Read the guide.\n';
		const root = flatTree({ ...tree, 'docs/guide.md': flat });
		const replaced: Inputs = {
			...inputs,
			replacements: [
				{
					from: 'docs/guide.md',
					sha256: createHash('sha256').update(flat).digest('hex'),
					content: 'Shared code lives in `src/lib/`.\n'
				}
			]
		};
		await stopsBeforeTheMove(
			root,
			apply(root, () => {}, replaced),
			'docs/guide.md:1: `src/lib/` names a flat path that the move splits or deletes'
		);
	});

	const workerRule = [
		"import path from 'node:path';",
		"import { fileURLToPath } from 'node:url';",
		'',
		"const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');",
		'export default SOURCE_ROOT;',
		''
	].join('\n');
	const withWorkerRule = () =>
		flatTree({ ...tree, 'eslint/rules/worker-scan-entry.js': workerRule });
	const workerSha = createHash('sha256').update(workerRule).digest('hex');

	const urlProbe = (literal: string) =>
		[
			"import { readFileSync } from 'node:fs';",
			'export function readProbe() {',
			`\treturn readFileSync(new URL('${literal}', import.meta.url), 'utf8');`,
			'}',
			''
		].join('\n');

	it.each([
		[
			'eslint/rules/l6-r8-url-probe.js',
			'../../src/lib/config/legal.ts?review',
			"names '../../src/lib/config/legal.ts?review', which resolves to src/lib/config/legal.ts; the move places it at packages/product-config/src/config/legal.ts, and the literal then names src/lib/config/legal.ts"
		],
		[
			'eslint/rules/l6-r9-file-scheme-probe.js',
			'file:../../src/lib/config/legal.ts?review',
			"names 'file:../../src/lib/config/legal.ts?review', which resolves to src/lib/config/legal.ts; the move places it at packages/product-config/src/config/legal.ts, and the literal then names src/lib/config/legal.ts"
		],
		[
			'eslint/rules/l6-r8-url-probe.js',
			'../../src/lib/config/%zz',
			"names '../../src/lib/config/%zz', whose file URL has no path the audit can read"
		]
	])(
		'stops before the move on %s with the file URL %s and names file and literal',
		async (file, literal, message) => {
			const root = flatTree({
				...tree,
				'src/lib/config/legal.ts': 'export const legal = 1;\n',
				[file]: urlProbe(literal)
			});
			await stopsBeforeTheMove(
				root,
				apply(root, () => {}, inputs),
				`${file}:3 ${message}`
			);
		}
	);

	it('stops before the move on a computed-base path that no entry binds, and names file and literal', async () => {
		const root = withWorkerRule();
		await stopsBeforeTheMove(
			root,
			apply(root, () => {}, inputs),
			"eslint/rules/worker-scan-entry.js:4 names '../../src', which resolves to src; the move splits it"
		);
	});

	it('writes the bound edit of a computed-base path that a replacement binds', async () => {
		const root = withWorkerRule();
		await apply(root, () => {}, {
			...inputs,
			replacements: [
				{
					from: 'eslint/rules/worker-scan-entry.js',
					sha256: workerSha,
					content: [["'../../src'", "'../../apps/web/src'"]]
				}
			]
		});
		expect(readFileSync(join(root, 'eslint/rules/worker-scan-entry.js'), 'utf8')).toContain(
			"'../../apps/web/src'"
		);
	});

	it('keeps a computed-base path that a kept entry names, and stops once the file changed', async () => {
		const kept = (sha256: string): Inputs => ({
			...inputs,
			keptReferences: [
				{
					from: 'eslint/rules/worker-scan-entry.js',
					sha256,
					literals: ["'../../src'"],
					reason: 'r'
				}
			]
		});
		const keeping = withWorkerRule();
		await apply(keeping, () => {}, kept(workerSha));
		expect(readFileSync(join(keeping, 'eslint/rules/worker-scan-entry.js'), 'utf8')).toContain(
			"'../../src'"
		);
		const stale = withWorkerRule();
		await stopsBeforeTheMove(
			stale,
			apply(stale, () => {}, kept('0'.repeat(64))),
			'eslint/rules/worker-scan-entry.js changed since its kept references in scripts/layout/references.ts were written'
		);
	});

	const withIgnores = (rules: string) => {
		const root = flatTree({ ...tree, '.gitignore': rules });
		const sha256 = createHash('sha256').update(rules).digest('hex');
		return {
			root,
			inputs: {
				...inputs,
				replacements: [{ from: '.gitignore', sha256, content: { image: 'lines' } }]
			} satisfies Inputs
		};
	};

	it('removes an ignored install output of the flat layout that the tree ignores at its moved place', async () => {
		const { root, inputs: imaged } = withIgnores('src/lib/emails/generated/\n');
		mkdirSync(join(root, 'src/lib/emails/generated'), { recursive: true });
		writeFileSync(join(root, 'src/lib/emails/generated/index.ts'), 'export {};\n');
		await apply(root, () => {}, imaged);
		const untracked = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
			cwd: root,
			encoding: 'utf8'
		}).stdout;
		expect(untracked).not.toContain('src/lib/emails/generated');
	});

	it('removes only the ignored files of an install output and moves a tracked file beside them', async () => {
		const { root, inputs: imaged } = withIgnores('src/lib/emails/generated/*.gen.ts\n');
		mkdirSync(join(root, 'src/lib/emails/generated'), { recursive: true });
		writeFileSync(join(root, 'src/lib/emails/generated/kept.ts'), 'export const kept = 1;\n');
		spawnSync('git', ['add', 'src/lib/emails/generated/kept.ts'], { cwd: root });
		spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'tracked'], {
			cwd: root
		});
		writeFileSync(join(root, 'src/lib/emails/generated/verification.gen.ts'), 'export {};\n');
		await apply(root, () => {}, imaged);
		expect(readFileSync(join(root, 'packages/emails/src/generated/kept.ts'), 'utf8')).toBe(
			'export const kept = 1;\n'
		);
		const untracked = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
			cwd: root,
			encoding: 'utf8'
		}).stdout;
		expect(untracked).not.toContain('verification.gen.ts');
	});

	it('stops before any write on a tracked file below an install output that the tree ignores', async () => {
		const { root, inputs: imaged } = withIgnores('src/lib/emails/generated/\n');
		mkdirSync(join(root, 'src/lib/emails/generated'), { recursive: true });
		writeFileSync(join(root, 'src/lib/emails/generated/tracked.ts'), 'export const tracked = 1;\n');
		spawnSync('git', ['add', '--force', 'src/lib/emails/generated/tracked.ts'], { cwd: root });
		spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'tracked'], {
			cwd: root
		});
		writeFileSync(join(root, 'src/lib/emails/generated/verification.ts'), 'export {};\n');
		const run = apply(root, () => {}, imaged);
		await expect(run).rejects.toThrow(
			'src/lib/emails/generated/tracked.ts is tracked, and the ignore rules of the tree ignore its place packages/emails/src/generated/tracked.ts'
		);
		await expect(run).rejects.not.toThrow(PartialTree);
		expect(readFileSync(join(root, 'src/lib/emails/generated/tracked.ts'), 'utf8')).toBe(
			'export const tracked = 1;\n'
		);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('keeps an ignored directory in place that ignores itself, as a hook installer writes it', async () => {
		const { root, inputs: imaged } = withIgnores('');
		mkdirSync(join(root, '.husky/_'), { recursive: true });
		writeFileSync(join(root, '.husky/_/.gitignore'), '*\n');
		writeFileSync(join(root, '.husky/_/pre-commit'), '#!/bin/sh\n');
		await apply(root, () => {}, imaged);
		const untracked = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
			cwd: root,
			encoding: 'utf8'
		}).stdout;
		expect(untracked).not.toContain('.husky');
		expect(readFileSync(join(root, '.husky/_/pre-commit'), 'utf8')).toBe('#!/bin/sh\n');
	});

	it('stops before the move on another ignored file that the tree would leave untracked, and names it', async () => {
		const { root, inputs: imaged } = withIgnores('static/.well-known/e2e-config.json\n');
		mkdirSync(join(root, 'static/.well-known'), { recursive: true });
		writeFileSync(join(root, 'static/.well-known/e2e-config.json'), '{}\n');
		await expect(apply(root, () => {}, imaged)).rejects.toThrow(
			'static/.well-known/e2e-config.json is ignored on the flat tree, and the ignore rules of the tree leave it untracked'
		);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('stops before the move on an install hook of a workspace manifest, and names the manifest', async () => {
		const root = flatTree({
			...tree,
			'packages/create-saas-starter/package.json': `${JSON.stringify({ name: 'create-saas-starter', scripts: { postinstall: 'echo probe' } })}\n`
		});
		await expect(apply(root, () => {}, inputs)).rejects.toThrow(
			'packages/create-saas-starter/package.json declares the install hook postinstall'
		);
		await expect(apply(root, () => {}, inputs)).rejects.not.toThrow(PartialTree);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('stops before the move on a nested run it cannot route, and names the manifest and the script', async () => {
		const root = flatTree({
			...tree,
			'package.json': `${JSON.stringify({
				name: 'fixture',
				imports: { '#lib/*': './src/lib/*' },
				scripts: { lint: 'bun run --watch generate', generate: 'bun x' }
			})}\n`
		});
		const owned: Inputs = {
			...inputs,
			owners: { ...inputs.owners, scripts: { lint: 'root', generate: 'backend' } }
		};
		await expect(apply(root, () => {}, owned)).rejects.toThrow(
			'package.json: the root script lint cannot move: It runs generate with the option --watch'
		);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('moves a reference link definition and the directory of a glob span in a guide', async () => {
		const root = flatTree({
			...tree,
			'docs/guide.md': [
				'See [the types][types] and `src/lib/chat/core/*.ts`.',
				'',
				'[types]: ../src/lib/chat/core/types.ts',
				''
			].join('\n')
		});
		await apply(root, () => {}, inputs);
		expect(readFileSync(join(root, 'docs/guide.md'), 'utf8')).toBe(
			[
				'See [the types][types] and `packages/backend/shared/chat/core/*.ts`.',
				'',
				'[types]: ../packages/backend/shared/chat/core/types.ts',
				''
			].join('\n')
		);
	});

	it('moves angle-delimited and titled destinations and a directory link without its slash, then formats them', async () => {
		const root = flatTree({
			...tree,
			'docs/guide.md': [
				'See [types](<../src/lib/chat/core/types.ts> "Types") and [core](../src/lib/chat/core).',
				'',
				'[types]: <../src/lib/chat/core/types.ts>',
				''
			].join('\n')
		});
		await apply(root, () => {}, inputs);
		expect(readFileSync(join(root, 'docs/guide.md'), 'utf8')).toBe(
			[
				"See [types](../packages/backend/shared/chat/core/types.ts 'Types') and [core](../packages/backend/shared/chat/core).",
				'',
				'[types]: ../packages/backend/shared/chat/core/types.ts',
				''
			].join('\n')
		);
	});

	it('stops on a guide link whose flat directory the move splits, and names the document and the link', async () => {
		const root = flatTree({
			...tree,
			'docs/guide.md':
				'Read [the guide](../README.md).\n\nShared code lives in [lib](<../src/lib/> "Lib").\n'
		});
		const run = apply(root, () => {}, inputs);
		await expect(run).rejects.toThrow(
			'docs/guide.md:3: the link <../src/lib/> names src/lib/, which the move splits; bind the link in scripts/layout/path-literals.ts'
		);
		await expect(run).rejects.not.toThrow(PartialTree);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('stops before the move on a guide link the reader cannot place, and names the document, the line and the link', async () => {
		const root = flatTree({
			...tree,
			'docs/guide.md': 'Intro.\n\n> Shared code lives in\n> [lib](../src/lib/).\n'
		});
		const run = apply(root, () => {}, inputs);
		await expect(run).rejects.toThrow(
			'docs/guide.md:4: the link ../src/lib/ sits where the reader cannot place it in the text; bind the link in scripts/layout/path-literals.ts'
		);
		await expect(run).rejects.not.toThrow(PartialTree);
		expect(readFileSync(join(root, 'src/routes/page.ts'), 'utf8')).toBe(tree['src/routes/page.ts']);
	});

	it('leaves link syntax in fenced, indented and inline code and in HTML of a guide alone', async () => {
		const guide = [
			'# Link syntax',
			'',
			'```md',
			'[sample](../src/lib/)',
			'```',
			'',
			'    [sample](../src/lib/)',
			'',
			'Write `[sample](../src/lib/)` for a link.',
			'',
			'<div>',
			'[sample](../src/lib/)',
			'</div>',
			''
		].join('\n');
		const root = flatTree({ ...tree, 'docs/l6-r3-fenced-markdown.md': guide });
		await apply(root, () => {}, inputs);
		expect(readFileSync(join(root, 'docs/l6-r3-fenced-markdown.md'), 'utf8')).toBe(guide);
	});

	it('moves a link to a file whose name holds a hash and keeps the hash in the path', async () => {
		const root = flatTree({
			...tree,
			'src/routes/l6-r3#fragment.ts': 'export {};\n',
			'docs/l6-r3-hash-links.md': [
				'[encoded](../src/routes/l6-r3%23fragment.ts?mode=view#top)',
				'[escaped](../src/routes/l6-r3\\#fragment.ts)',
				''
			].join('\n')
		});
		await apply(root, () => {}, inputs);
		const guide = readFileSync(join(root, 'docs/l6-r3-hash-links.md'), 'utf8');
		expect(guide).toBe(
			[
				'[encoded](../apps/web/src/routes/l6-r3%23fragment.ts?mode=view#top)',
				'[escaped](../src/routes/l6-r3#fragment.ts)',
				''
			].join('\n')
		);
		const url = new URL(
			'../apps/web/src/routes/l6-r3%23fragment.ts?mode=view#top',
			pathToFileURL(join(root, 'docs/l6-r3-hash-links.md'))
		);
		expect([url.search, url.hash]).toEqual(['?mode=view', '#top']);
		expect(readFileSync(fileURLToPath(url), 'utf8')).toBe('export {};\n');
	});

	it('moves the path of a link with a query or a fragment and keeps both, then formats it', async () => {
		const root = flatTree({
			...tree,
			'src/routes/l6-r4-query.ts': 'export const query = 1;\n',
			'docs/l6-r4-query.md': [
				'[query](../src/routes/l6-r4-query.ts?mode=view)',
				'',
				'[ordinary](../src/routes/l6-r4-query.ts)',
				'',
				'[angle](<../src/routes/l6-r4-query.ts?mode=view>)',
				'',
				'[both](../src/routes/l6-r4-query.ts?mode=view#top)',
				''
			].join('\n')
		});
		await apply(root, () => {}, inputs);
		const guide = readFileSync(join(root, 'docs/l6-r4-query.md'), 'utf8');
		expect(guide).toBe(
			[
				'[query](../apps/web/src/routes/l6-r4-query.ts?mode=view)',
				'',
				'[ordinary](../apps/web/src/routes/l6-r4-query.ts)',
				'',
				'[angle](../apps/web/src/routes/l6-r4-query.ts?mode=view)',
				'',
				'[both](../apps/web/src/routes/l6-r4-query.ts?mode=view#top)',
				''
			].join('\n')
		);
		const base = pathToFileURL(join(root, 'docs/l6-r4-query.md'));
		const urls = [...guide.matchAll(/\]\(([^)]+)\)/g)].map(
			([, destination]) => new URL(destination!, base)
		);
		expect(urls.map(({ search, hash }) => search + hash)).toEqual([
			'?mode=view',
			'',
			'?mode=view',
			'?mode=view#top'
		]);
		for (const url of urls)
			expect(readFileSync(fileURLToPath(url), 'utf8')).toBe('export const query = 1;\n');
	});

	it('stops on a guide span whose flat directory the move splits, and names the document and the span', async () => {
		const root = flatTree({ ...tree, 'docs/guide.md': 'Shared code lives in `src/lib/`.\n' });
		await expect(apply(root, () => {}, inputs)).rejects.toThrow(
			'docs/guide.md:1: `src/lib/` names a flat path that the move splits or deletes'
		);
	});

	it('stops on a guide command whose named test runs in another workspace', async () => {
		const root = flatTree({
			...tree,
			'package.json': `${JSON.stringify({
				name: 'fixture',
				imports: { '#lib/*': './src/lib/*' },
				scripts: { 'test:unit': 'vitest --run' }
			})}\n`,
			'src/lib/emails/stream.test.ts': 'export {};\n',
			'docs/guide.md': 'Run `bun run test:unit -- stream.test.ts -u`.\n'
		});
		const owned: Inputs = {
			...inputs,
			owners: { ...inputs.owners, scripts: { 'test:unit': 'web' } }
		};
		await expect(apply(root, () => {}, owned)).rejects.toThrow(
			'docs/guide.md:1: bun run test:unit names stream.test.ts, a test of emails, and runs in web'
		);
	});

	it('names the failed step, the partial tree and the commands that restore it', async () => {
		const root = flatTree(tree);
		const source = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
		const failing = {
			name: 'failing',
			input: 'the test',
			run: () => {
				throw new Error('planted failure');
			}
		};
		const run = apply(root, () => {}, inputs, [STEPS[0]!, failing]);
		await expect(run).rejects.toThrow(PartialTree);
		await expect(run).rejects.toThrow(
			[
				'planted failure',
				'The step failing failed after the move started, and the checkout holds a partial tree.',
				'Restore the source commit with:',
				`  git reset --hard ${source.stdout.trim()}`,
				'  git clean -d --force'
			].join('\n')
		);
	});
});

describe('apply', () => {
	let directory: string | undefined;
	afterEach(() => {
		if (directory) rmSync(directory, { recursive: true, force: true });
		directory = undefined;
	});

	it('refuses a checkout with uncommitted changes and leaves it as it was', async () => {
		directory = mkdtempSync(join(tmpdir(), 'layout-apply-'));
		const git = (...args: string[]) =>
			spawnSync('git', args, { cwd: directory, encoding: 'utf8' }).status;
		expect(git('init', '--quiet')).toBe(0);
		writeFileSync(join(directory, 'package.json'), '{}\n');
		expect(git('add', 'package.json')).toBe(0);
		expect(git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'flat')).toBe(0);
		writeFileSync(join(directory, 'stray.ts'), '');
		await expect(apply(directory, () => {})).rejects.toThrow(
			'The checkout has uncommitted changes:\n?? stray.ts'
		);
		expect(readFileSync(join(directory, 'package.json'), 'utf8')).toBe('{}\n');
	});
});

describe('globImage', () => {
	const covered = (glob: string, path: string) =>
		(globImage(BASE_TABLE, glob) ?? [glob]).some((image) => posix.matchesGlob(path, image));

	it('gives a new file beside a moved file the selectors its flat sibling gets', () => {
		expect(
			[
				['src/lib/effect/**', 'packages/backend/shared/effect/review-new-errors.ts'],
				['src/**/*.ts', 'packages/backend/shared/effect/review-new-errors.ts'],
				['src/**/*.svelte.ts', 'packages/ui/src/review-new-theme.svelte.ts'],
				['scripts/*.ts', 'packages/backend/scripts/review-new.ts'],
				['src/**/*.test.ts', 'packages/ui/src/hooks/review-new.test.ts']
			].map(([glob, path]) => covered(glob!, path!))
		).toEqual([true, true, true, true, true]);
	});

	it('keeps a file list where the files share their place with files from elsewhere', () => {
		expect(covered('scripts/__fixtures__/**', 'packages/tooling/src/private-checkout.ts')).toBe(
			true
		);
		expect(covered('scripts/__fixtures__/**', 'packages/tooling/src/review-new.ts')).toBe(false);
	});
});

describe('imageLiterals', () => {
	it('moves a quoted path and keeps a quoted word that names a moved directory', () => {
		const text = "const classes = ['static', 'e2e'];\nconst files = ['static/**', 'e2e/**'];\n";
		expect(
			imageLiterals(BASE_TABLE, { from: 'eslint.config.js', to: 'eslint.config.js' }, text).text
		).toBe(
			"const classes = ['static', 'e2e'];\nconst files = ['apps/web/static/**', 'apps/web/e2e/**'];\n"
		);
	});

	it('leaves a kept path as it is and moves the others', () => {
		const text = "const roots = ['src/', 'static/**'];\n";
		const moved = (keep: readonly string[]) =>
			imageLiterals(
				BASE_TABLE,
				{ from: 'scripts/static-checks.test.ts', to: 'scripts/static-checks.test.ts' },
				text,
				undefined,
				keep
			).text;
		expect(moved(['src/'])).toBe("const roots = ['src/', 'apps/web/static/**'];\n");
		expect(moved([])).not.toContain("'src/'");
	});
});

describe('sparseProblems', () => {
	const members = [
		{
			root: 'packages/eslint-plugin/',
			name: 'eslint-plugin-saas-starter',
			depends: ['@repo/tooling']
		},
		{ root: 'packages/tooling/', name: '@repo/tooling', depends: [] },
		{ root: 'apps/web/', name: '@repo/web', depends: ['@repo/tooling'] }
	];
	const job = (entries: readonly string[]) =>
		new Map([
			[
				'.github/workflows/job.yml',
				`      - uses: actions/checkout@v7\n        with:\n          sparse-checkout: |\n${entries.map((entry) => `            ${entry}\n`).join('')}      - run: bun install --frozen-lockfile\n`
			]
		]);

	it('names a workspace manifest that a listed member depends on and the list leaves out', () => {
		expect(
			sparseProblems(job(['/package.json', '/packages/eslint-plugin/package.json']), members)
		).toEqual([
			'.github/workflows/job.yml: the sparse checkout holds packages/eslint-plugin/package.json, which depends on @repo/tooling, and leaves out packages/tooling/package.json'
		]);
	});

	it('accepts the manifest listed itself or under a listed directory', () => {
		expect(
			sparseProblems(
				job(['/packages/eslint-plugin/package.json', '/packages/tooling/package.json']),
				members
			)
		).toEqual([]);
		expect(
			sparseProblems(job(['/packages/eslint-plugin/package.json', '/packages/tooling/']), members)
		).toEqual([]);
	});
});

describe('i18nScanProblems', () => {
	it('stops on a flat file the scans skip whose image the scans of the tree read, and names it', () => {
		const table = createMoveTable([
			...BASE_TABLE.rules,
			{ from: 'content/', to: 'packages/backend/shared/content/', owner: 'backend' }
		]);
		const wider = (path: string, to: string) =>
			`${path} moves to ${to}, which the i18n key scans of apps/web/scripts/i18n-used-keys.test.ts and i18n-orphan-keys.test.ts read, and the flat scans do not; the tree has no exclusion that keeps it out`;
		expect(
			i18nScanProblems({
				flatPaths: [
					'src/i18n/l6-r2-probe.ts',
					'src/i18n/nested/probe.svelte',
					'src/i18n/en.json',
					'src/i18n/probe.test.ts',
					'src/lib/convex/_generated/api.ts',
					'src/lib/emails/__fixtures__/probe.ts',
					'src/lib/i18n/languages.ts',
					'content/probe.ts',
					'content/probe.md',
					'content/_generated/probe.ts',
					'content/__fixtures__/probe.ts'
				],
				table
			})
		).toEqual([
			wider('src/i18n/l6-r2-probe.ts', 'packages/product-config/src/i18n/l6-r2-probe.ts'),
			wider('src/i18n/nested/probe.svelte', 'packages/product-config/src/i18n/nested/probe.svelte'),
			wider('content/probe.ts', 'packages/backend/shared/content/probe.ts')
		]);
	});

	it('reads the image of every flat source file outside src/i18n', () => {
		expect(i18nScanProblems(flat)).toEqual([]);
	});

	it('names a flat source file whose image no scan root holds', () => {
		const withoutEmails = I18N_SCAN_IMAGE.filter(([workspace]) => workspace !== 'emails');
		expect(
			i18nScanProblems(
				{ flatPaths: ['src/i18n/en.json', 'src/lib/emails/templates/types.ts'], table: BASE_TABLE },
				withoutEmails
			)
		).toEqual([
			expect.stringMatching(
				/^src\/lib\/emails\/templates\/types\.ts moves to packages\/emails\/src\/templates\/types\.ts, which the i18n key scans/
			)
		]);
	});
});

describe('filterProblems', () => {
	const workflow = (paths: readonly string[]) =>
		pathFilters(
			`on:\n  pull_request:\n    paths:\n${paths.map((path) => `      - '${path}'\n`).join('')}`
		);
	const place = (path: string) => BASE_TABLE.place(path)?.to ?? undefined;
	const files = ['src/test/jsdom-animation-frame.ts', 'src/routes/page.ts', 'README.md'];

	it('names a flat file the flat filter selects whose image the tree filter leaves out', () => {
		expect(
			filterProblems('node.yml', files, place, workflow(['src/**']), workflow(['apps/web/src/**']))
		).toEqual([
			'node.yml pull_request: the flat filter selects src/test/jsdom-animation-frame.ts, and the filter of the tree does not select its image packages/tooling/test-setup/jsdom-animation-frame.ts'
		]);
	});

	it('accepts a tree filter that selects every image, and honours a negated pattern', () => {
		expect(
			filterProblems(
				'node.yml',
				files,
				place,
				workflow(['src/**', '!src/test/**']),
				workflow(['apps/web/src/**'])
			)
		).toEqual([]);
	});
});

describe('testsSetDevDependencies', () => {
	const text = `export const pathSets = {
	tests: {
		workspaceManifests: {
			'apps/web/': {
				removedScripts: ['test:e2e'],
				replacedScripts: { test: 'bun run test:unit' },
				devDependencies: ['@repo/emails', 'miniflare']
			},
			'packages/ui/': {
				removedScripts: [],
				replacedScripts: {},
				devDependencies: []
			}
		}
	}
};`;

	it('reads the devDependencies that the tests set removes from one workspace', () => {
		expect(testsSetDevDependencies(text, 'apps/web/')).toEqual(['@repo/emails', 'miniflare']);
		expect(testsSetDevDependencies(text, 'packages/ui/')).toEqual([]);
		expect(testsSetDevDependencies(text, 'packages/emails/')).toEqual([]);
	});
});

describe('pathReferences', () => {
	it('reads the file path of a URL without its query and fragment, and refuses one it cannot decode', () => {
		const text = [
			"new URL('../a/b.ts?raw#x', import.meta.url);",
			"new URL('./c%20d.ts', import.meta.url);",
			"new URL('./%zz', import.meta.url);",
			"new URL('https://example.com/x', import.meta.url);",
			"new URL('file:../a/e.ts#y', import.meta.url);",
			"new URL('file:///abs/x.ts', import.meta.url);",
			''
		].join('\n');
		expect(pathReferences('scripts/tool.ts', text)).toEqual([
			{ line: 1, literal: "'../a/b.ts?raw#x'", path: '../a/b.ts', base: 'file' },
			{ line: 2, literal: "'./c%20d.ts'", path: 'c d.ts', base: 'file' },
			{ line: 3, literal: "'./%zz'", path: './%zz', base: 'unread' },
			{ line: 5, literal: "'file:../a/e.ts#y'", path: '../a/e.ts', base: 'file' }
		]);
	});

	it('reads computed-base paths, the constants they build and loose relative strings, and no import', () => {
		const text = [
			"import a from './a';",
			'const HERE = path.dirname(fileURLToPath(import.meta.url));',
			"const ROOT = path.resolve(HERE, '..');",
			"export const lib = join(ROOT, 'src/lib');",
			"export const url = new URL('../static/x.svg', import.meta.url);",
			"export const named = path.join(__dirname, 'fixtures', name, 'x');",
			"export const loose = ['./data/x.json', await import('./b')];",
			"export const rooted = ['src/lib/x.ts', 'not a path', 'https://example.com/a'];",
			''
		].join('\n');
		expect(pathReferences('scripts/tool.ts', text)).toEqual([
			{ line: 3, literal: "'..'", path: '..', base: 'file' },
			{ line: 4, literal: "'src/lib'", path: '../src/lib', base: 'file' },
			{ line: 5, literal: "'../static/x.svg'", path: '../static/x.svg', base: 'file' },
			{ line: 6, literal: "'fixtures'", path: 'fixtures', base: 'file' },
			{ line: 7, literal: "'./data/x.json'", path: './data/x.json', base: 'loose' },
			{ line: 8, literal: "'src/lib/x.ts'", path: 'src/lib/x.ts', base: 'root' }
		]);
	});
});

describe('referenceProblems', () => {
	const places: Record<string, string | null> = {
		'tools/run.ts': 'apps/web/tools/run.ts',
		'tools/keep.ts': 'apps/web/tools/keep.ts',
		'static/logo.svg': 'apps/web/static/logo.svg',
		'lib/a.ts': 'packages/a/a.ts',
		'lib/b.ts': 'packages/b/b.ts',
		'old/gone.ts': null,
		'conf/x/y.ts': 'apps/web/y.ts',
		'docs/a.md': 'docs/a.md',
		'bound.ts': 'bound.ts'
	};
	const texts: Record<string, string> = {
		'tools/run.ts': [
			"join(import.meta.dirname, '../static/logo.svg');",
			"join(import.meta.dirname, '..');",
			"join(import.meta.dirname, '../lib');",
			"join(import.meta.dirname, '../old/gone.ts');",
			"join(import.meta.dirname, '../out');",
			"const keys = ['../lib/a.ts', '../nothing.ts'];",
			"join(import.meta.dirname, '../conf');",
			"join(import.meta.dirname, '../static/');",
			"const rooted = ['docs/a.md', 'tools/keep.ts', 'lib/a.ts'];",
			''
		].join('\n'),
		'tools/keep.ts': "join(import.meta.dirname, '..');\njoin(import.meta.dirname, '../lib');\n",
		'bound.ts': "join(import.meta.dirname, 'lib');\n"
	};
	const sha = (path: string) => createHash('sha256').update(texts[path]!).digest('hex');
	const audit = (kept: Parameters<typeof referenceProblems>[0]['kept']) =>
		referenceProblems({
			place: (path) => places[path],
			home: (path) => (path.startsWith('apps/web/') ? 'apps/web/' : ''),
			flatPaths: Object.keys(places),
			read: (path) => texts[path] ?? '',
			bound: new Set(['bound.ts']),
			kept
		}).map((problem) => problem.replace(/\. Bind the file in .*$/, ''));

	it('names each reference whose literal names another path after the move, and no kept or bound one', () => {
		const keep = {
			from: 'tools/keep.ts',
			sha256: sha('tools/keep.ts'),
			literals: ["'..'"],
			reason: 'r'
		};
		expect(audit([keep])).toEqual([
			"tools/run.ts:2 names '..', which resolves to the checkout root; the move places it at the checkout root, and the literal then names apps/web",
			"tools/run.ts:3 names '../lib', which resolves to lib; the move splits it",
			"tools/run.ts:4 names '../old/gone.ts', which resolves to old/gone.ts; the move deletes it",
			"tools/run.ts:5 names '../out', which resolves to out, which nothing tracked holds; the move makes the literal name apps/web/out",
			"tools/run.ts:6 names '../lib/a.ts', which resolves to lib/a.ts; the move places it at packages/a/a.ts, and the literal then names apps/web/lib/a.ts",
			"tools/run.ts:7 names '../conf', which resolves to conf; the move splits it",
			"tools/run.ts:9 names 'lib/a.ts', which resolves to lib/a.ts; the move places it at packages/a/a.ts, and the literal then names apps/web/lib/a.ts",
			"tools/keep.ts:2 names '../lib', which resolves to lib; the move splits it"
		]);
	});

	it('names a kept literal that the move no longer changes and a kept file that a replacement binds', () => {
		const problems = audit([
			{
				from: 'tools/keep.ts',
				sha256: sha('tools/keep.ts'),
				literals: ["'..'", "'.'"],
				reason: 'r'
			},
			{ from: 'bound.ts', sha256: sha('bound.ts'), literals: ["'lib'"], reason: 'r' }
		]);
		expect(problems).toContain("tools/keep.ts keeps '.', which names the same path after the move");
		expect(problems).toContain(
			'bound.ts has a replacement and kept references; keep it in one of them'
		);
	});
});
