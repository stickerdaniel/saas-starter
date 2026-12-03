import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deletePathSets, reduceManifest } from './export-profile';
import { FLAT_TREE, pathSets, type WorkspaceRoot } from './path-sets';

interface Subject {
	readonly file: string;
	readonly workspace?: WorkspaceRoot;
}

const FLAT_ROOT: Subject = { file: join(import.meta.dirname, '..', 'package.json') };
const V3_FIXTURE = join(import.meta.dirname, '__fixtures__', 'template-setup', 'v3');
const v3 = (workspace: WorkspaceRoot): Subject => ({
	file: join(V3_FIXTURE, workspace, 'package.json'),
	workspace
});
const read = ({ file }: Subject) => readFileSync(file, 'utf8');

const CREATOR = 'packages/create-saas-starter/';

interface Manifest {
	scripts: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies: Record<string, string>;
	exports?: Record<string, string>;
}

const removed = (full: object, reduced: object) =>
	Object.keys(full).filter((name) => !Object.hasOwn(reduced, name));

const renamed = (full: Manifest): Manifest => {
	const { 'test:e2e': e2e = '', ...scripts } = full.scripts;
	return { ...full, scripts: { ...scripts, 'ci:e2e': e2e } };
};

const miniflareBack = (full: Manifest, workspace?: WorkspaceRoot): Manifest => {
	const reduced: Manifest = JSON.parse(reduceManifest(JSON.stringify(full), ['tests'], workspace));
	return { ...reduced, devDependencies: { ...reduced.devDependencies, miniflare: '^4.0.0' } };
};

describe('reduceManifest', () => {
	it('returns the text unchanged when no set is removed, whatever its formatting', () => {
		const compact = '{"scripts":{"test":"vitest"},"devDependencies":{}}';
		expect(reduceManifest(compact, [])).toBe(compact);
	});

	it.each<[string, Subject, string, string[], string[]]>([
		[
			'package.json',
			FLAT_ROOT,
			'bun run test:unit && bun run check:table-scroll && bun run test:cli && bun run check:streamdown-overlay',
			[
				'check:docs-fixture',
				'check:reduced-export',
				'check:created-project',
				'test:e2e',
				'test:e2e:headed',
				'test:properties',
				'test:bun',
				'test:upstream-report'
			],
			[
				'@antithesishq/bombadil',
				'@axe-core/playwright',
				'@sentry/core',
				'@tailwindcss/node',
				'dom-accessibility-api',
				'miniflare',
				'strip-ansi',
				'tinyglobby'
			]
		],
		[
			'the workspace root package.json',
			v3(''),
			"bun run --filter './apps/*' --filter './packages/*' test",
			['check:reduced-export', 'check:created-project', 'test:upstream-report'],
			['@tailwindcss/oxide', 'strip-ansi', 'tinyglobby', 'yaml']
		],
		[
			'apps/web/package.json',
			v3('apps/web/'),
			'bun run test:unit && bun run check:table-scroll && bun run check:streamdown-overlay',
			['check:docs-fixture', 'test:e2e', 'test:e2e:headed'],
			['@axe-core/playwright', '@sentry/core', 'convex-test', 'dom-accessibility-api', 'miniflare']
		]
	])(
		'runs only the remaining suites of %s and drops the dependencies only the tests used',
		(_, subject, test, scripts, dependencies) => {
			const full: Manifest = JSON.parse(read(subject));
			const reduced: Manifest = JSON.parse(
				reduceManifest(read(subject), ['tests'], subject.workspace)
			);

			expect(reduced.scripts.test).toBe(test);
			expect(removed(full.scripts, reduced.scripts)).toEqual(scripts);
			expect(removed(full.devDependencies, reduced.devDependencies)).toEqual(dependencies);
			expect(reduced.dependencies).toEqual(full.dependencies);
		}
	);

	it.each<
		[string, string, Subject, (full: Manifest, workspace?: WorkspaceRoot) => Manifest, string]
	>([
		[
			'package.json',
			'whose suite scripts were renamed',
			FLAT_ROOT,
			renamed,
			'it names the scripts ["check:created-project","check:docs-fixture","check:reduced-export","test:bun","test:e2e:headed","test:properties","test:upstream-report"] and the devDependencies ["@antithesishq/bombadil","@axe-core/playwright","@sentry/core","@tailwindcss/node","dom-accessibility-api","miniflare","strip-ansi","tinyglobby"]'
		],
		[
			'package.json',
			'that is reduced but has miniflare back',
			FLAT_ROOT,
			miniflareBack,
			'it names the scripts [] and the devDependencies ["miniflare"]'
		],
		[
			'apps/web/package.json',
			'whose suite scripts were renamed',
			v3('apps/web/'),
			renamed,
			'it names the scripts ["check:docs-fixture","test:e2e:headed"] and the devDependencies ["@axe-core/playwright","@sentry/core","convex-test","dom-accessibility-api","miniflare"]'
		],
		[
			'apps/web/package.json',
			'that is reduced but has miniflare back',
			v3('apps/web/'),
			miniflareBack,
			'it names the scripts [] and the devDependencies ["miniflare"]'
		]
	])('throws for %s %s', (label, _, subject, shape, names) => {
		const text = JSON.stringify(shape(JSON.parse(read(subject)), subject.workspace));

		expect(() => reduceManifest(text, ['tests'], subject.workspace)).toThrow(
			`${label} is neither full nor reduced for the tests set: ${names}`
		);
	});

	it.each<[string, Subject]>([
		['package.json', FLAT_ROOT],
		['the workspace root package.json', v3('')],
		['apps/web/package.json', v3('apps/web/')]
	])('returns %s as it is once it is reduced', (_, subject) => {
		const reduced = reduceManifest(read(subject), ['tests'], subject.workspace);
		const compact = JSON.stringify(JSON.parse(reduced));

		expect(reduceManifest(compact, ['tests'], subject.workspace)).toBe(compact);
	});

	it('drops the testing exports of a workspace manifest and keeps its other exports', () => {
		const full: Manifest = {
			...JSON.parse(read(v3('apps/web/'))),
			exports: { '.': './src/index.ts', './testing/harness': './src/testing/harness.ts' }
		};
		const reduced: Manifest = JSON.parse(
			reduceManifest(JSON.stringify(full), ['tests'], 'apps/web/')
		);

		expect(reduced.exports).toEqual({ '.': './src/index.ts' });
	});

	it('sets a replaced script that differs and keeps a manifest that has it as it is', () => {
		const reduced = reduceManifest(
			JSON.stringify({ scripts: { build: 'tsc', test: 'vitest run' } }),
			['tests'],
			CREATOR
		);

		expect(JSON.parse(reduced).scripts).toEqual({
			build: 'tsc',
			test: 'vitest run --passWithNoTests'
		});
		expect(reduceManifest(reduced, ['tests'], CREATOR)).toBe(reduced);
	});

	it('throws for a manifest that lacks a script the set only replaces', () => {
		expect(() =>
			reduceManifest(JSON.stringify({ scripts: { build: 'tsc' } }), ['tests'], CREATOR)
		).toThrow(
			`${CREATOR}package.json is neither full nor reduced for the tests set: it lacks the scripts ["test"]`
		);
	});

	it('keeps the suite scripts and dependencies of a workspace the set does not list', () => {
		const text = JSON.stringify({
			scripts: {
				test: 'vitest run',
				...Object.fromEntries(pathSets.tests.removedScripts.map((script) => [script, 'vitest']))
			},
			devDependencies: Object.fromEntries(
				pathSets.tests.devDependencies.map((dependency) => [dependency, '^1.0.0'])
			),
			exports: { '.': './src/index.ts' }
		});

		expect(reduceManifest(text, ['tests'], 'packages/emails/')).toBe(text);
	});

	it('drops only the testing exports of a workspace the set does not list', () => {
		const full = {
			scripts: { test: 'vitest run' },
			devDependencies: { miniflare: '^4.0.0' },
			exports: { '.': './src/index.ts', './testing/clock': './src/testing/clock.ts' }
		};

		expect(
			JSON.parse(reduceManifest(JSON.stringify(full), ['tests'], 'packages/tooling/'))
		).toEqual({ ...full, exports: { '.': './src/index.ts' } });
	});
});

describe('deletePathSets', () => {
	let tree = '';
	afterEach(() => rmSync(tree, { recursive: true, force: true }));

	it('deletes the listed files of the set and their emptied directories, and keeps every other file', () => {
		tree = mkdtempSync(join(tmpdir(), 'export-profile-'));
		const tracked = [
			'e2e/utils/auth.ts',
			'src/lib/confect/emails/queries.spec.ts',
			'src/lib/effect/clock.test.ts',
			'src/lib/effect/clock.ts',
			'src/lib/components/test-fixtures/StreamdownOverlayHarness.svelte'
		];
		const ignored = ['e2e/.auth/session.json', 'test-results/trace.test.ts'];
		for (const file of [...tracked, ...ignored]) {
			mkdirSync(dirname(join(tree, file)), { recursive: true });
			writeFileSync(join(tree, file), '');
		}

		expect(deletePathSets(tree, tracked, ['tests'], FLAT_TREE)).toEqual([
			'e2e/utils/auth.ts',
			'src/lib/effect/clock.test.ts'
		]);
		expect([...tracked, ...ignored].filter((file) => existsSync(join(tree, file)))).toEqual([
			'src/lib/confect/emails/queries.spec.ts',
			'src/lib/effect/clock.ts',
			'src/lib/components/test-fixtures/StreamdownOverlayHarness.svelte',
			...ignored
		]);
		expect(existsSync(join(tree, 'e2e/utils'))).toBe(false);
	});

	it('skips a listed file that is gone and keeps an empty directory it did not empty', () => {
		tree = mkdtempSync(join(tmpdir(), 'export-profile-'));
		const tracked = [
			'e2e/public-a11y.spec.ts',
			'e2e/utils/auth.ts',
			'packages/create-saas-starter/test/target.test.ts',
			'scripts/__fixtures__/static-checks/private-checkout.ts'
		];
		mkdirSync(join(tree, 'e2e/utils'), { recursive: true });
		writeFileSync(join(tree, 'e2e/utils/auth.ts'), '');
		mkdirSync(join(tree, 'scripts/__fixtures__/static-checks'), { recursive: true });

		expect(deletePathSets(tree, tracked, ['tests'], FLAT_TREE)).toEqual(['e2e/utils/auth.ts']);
		expect(deletePathSets(tree, tracked, ['tests'], FLAT_TREE)).toEqual([]);
		expect(
			['e2e', 'scripts/__fixtures__/static-checks'].filter((path) => existsSync(join(tree, path)))
		).toEqual(['scripts/__fixtures__/static-checks']);
	});

	it('keeps an empty e2e directory when its only listed file is already gone', () => {
		tree = mkdtempSync(join(tmpdir(), 'export-profile-'));
		mkdirSync(join(tree, 'e2e'));

		expect(deletePathSets(tree, ['e2e/public-a11y.spec.ts'], ['tests'], FLAT_TREE)).toEqual([]);
		expect(existsSync(join(tree, 'e2e'))).toBe(true);
	});

	it('deletes nothing and throws when an ancestor of a listed file is a link', () => {
		tree = mkdtempSync(join(tmpdir(), 'export-profile-'));
		const outside = mkdtempSync(join(tmpdir(), 'export-profile-outside-'));
		try {
			writeFileSync(join(outside, 'public.spec.ts'), 'outside');
			mkdirSync(join(tree, 'app'));
			writeFileSync(join(tree, 'app/app.test.ts'), '');
			symlinkSync(outside, join(tree, 'e2e'), process.platform === 'win32' ? 'junction' : 'dir');

			expect(() =>
				deletePathSets(tree, ['app/app.test.ts', 'e2e/public.spec.ts'], ['tests'], FLAT_TREE)
			).toThrow('Could not delete e2e/public.spec.ts: its ancestor e2e is no directory');
			expect(existsSync(join(outside, 'public.spec.ts'))).toBe(true);
			expect(existsSync(join(tree, 'app/app.test.ts'))).toBe(true);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it('deletes nothing and throws when a listed path is no regular file', () => {
		tree = mkdtempSync(join(tmpdir(), 'export-profile-'));
		mkdirSync(join(tree, 'e2e/utils'), { recursive: true });
		writeFileSync(join(tree, 'e2e/a.spec.ts'), '');

		expect(() =>
			deletePathSets(tree, ['e2e/a.spec.ts', 'e2e/utils'], ['tests'], FLAT_TREE)
		).toThrow('Could not delete e2e/utils: it is no regular file');
		expect(existsSync(join(tree, 'e2e/a.spec.ts'))).toBe(true);
	});
});
