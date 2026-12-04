import * as fs from 'node:fs';
import * as path from 'node:path';
import { glob } from 'tinyglobby';
import { describe, expect, it } from 'vitest';
import { configDefaults } from 'vitest/config';
import {
	BaseSequencer,
	type ResolvedConfig,
	type TestProject,
	type TestSequencerConstructor,
	type TestSpecification,
	type Vitest
} from 'vitest/node';
import { parse as parseYaml } from 'yaml';
import { creatorPackageState } from './static-checks';
import { WORKSPACE_CHECK_LAYOUT } from './workspace-check-layout';
import { SETUP_LAYOUTS } from './template-setup';
import { HEAVY_TOOLING_SUITES, HeavySuiteSequencer } from './heavy-suites';
import {
	HEAVY_TOOLING_SUITES as WEB_HEAVY_TOOLING_SUITES,
	heavySuiteSequencer
} from '../apps/web/scripts/vitest-sequencer';
import { sharedTestSettings, toolingTestSettings } from '../packages/tooling/src/vitest-settings';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATIC_CHECKS = /^scripts\/static-checks[^/]*\.test\.ts$/;

/**
 * The test files of each project in vite.config.ts, globbed the way Vitest 5.0.5 does
 * (`globProjectFiles`). Both projects extend the root settings, so the tooling exclude adds to
 * the shared one; the app include repeats the app project's in vite.config.ts.
 */
const PROJECTS = [
	{
		name: toolingTestSettings.name,
		include: configDefaults.include,
		exclude: [
			...sharedTestSettings.exclude,
			...toolingTestSettings.exclude,
			'apps/**',
			'packages/**'
		]
	},
	{
		name: 'app',
		include: configDefaults.include.map((pattern) => `src/${pattern}`),
		exclude: sharedTestSettings.exclude
	}
];

/**
 * A specification with the fields the sequencers read: `moduleId` (`BaseSequencer.shard`),
 * `project.name` (`HeavySuiteSequencer.shard`) and `pool` (the completeness key below).
 */
function specification(project: string, moduleId: string): TestSpecification {
	const spec = { moduleId, pool: 'forks', project: { name: project } } satisfies Pick<
		TestSpecification,
		'moduleId' | 'pool'
	> & { project: Pick<TestProject, 'name'> };
	return spec as unknown as TestSpecification;
}

/** The part of the Vitest context that `shard` reads. */
function shardContext(index: number, count: number): Vitest {
	const ctx = { config: { root: ROOT, shard: { index, count } } } satisfies {
		config: Pick<ResolvedConfig, 'root' | 'shard'>;
	};
	return ctx as unknown as Vitest;
}

const specs = (
	await Promise.all(
		PROJECTS.map(async ({ name, include, exclude }) =>
			(
				await glob([...include], {
					dot: true,
					cwd: ROOT,
					ignore: [...exclude],
					expandDirectories: false
				})
			).map((file) => specification(name, path.resolve(ROOT, file).replaceAll('\\', '/')))
		)
	)
).flat();

const relative = (spec: TestSpecification) =>
	path.relative(ROOT, spec.moduleId).replaceAll('\\', '/');
const key = (spec: TestSpecification) => `${spec.project.name} ${relative(spec)} ${spec.pool}`;
const isHeavy = (spec: TestSpecification) => HEAVY_TOOLING_SUITES.includes(relative(spec));
const isTooling = (spec: TestSpecification) => spec.project.name === toolingTestSettings.name;

const matrix = (
	parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/static-checks.yml'), 'utf-8')) as {
		jobs: Record<string, { strategy?: { matrix?: { include?: Array<{ count: number }> } } }>;
	}
).jobs['unit-test-shards']?.strategy?.matrix?.include;
if (!matrix?.length) throw new TypeError('the unit-test-shards job carried no matrix rows');
const COUNTS = [...new Set([5, 6, ...matrix.map((row) => row.count)])];

/** Runs `shard` for every index of `count`, the way one CI job per index would. */
async function partition(
	Sequencer: TestSequencerConstructor,
	files: TestSpecification[],
	count: number
): Promise<TestSpecification[][]> {
	const shards: TestSpecification[][] = [];
	for (let index = 1; index <= count; index++) {
		shards.push(await new Sequencer(shardContext(index, count)).shard([...files]));
	}
	return shards;
}

const keys = (shards: TestSpecification[][], keep: (spec: TestSpecification) => boolean) =>
	shards.map((shard) => shard.filter(keep).map(key).sort());

interface Checkout {
	readonly discovered: ReadonlySet<string>;
	readonly creator: 'present' | 'absent';
}

const CREATOR_ROOT_TESTS: readonly string[] = SETUP_LAYOUTS[2].creator.rootTests;
const SETUP_INTEGRATION_SUITE = 'scripts/template-setup.integration.test.ts';

function heavySuitesOf(listed: readonly string[], { discovered, creator }: Checkout) {
	const placed = listed.flatMap((file, position) =>
		discovered.has(file) ? [{ file, position }] : []
	);
	const missing = listed.filter(
		(file) => !discovered.has(file) && (creator === 'present' || !CREATOR_ROOT_TESTS.includes(file))
	);
	return { placed, missing };
}

const CHECKOUT: Checkout = {
	discovered: new Set(specs.filter(isTooling).map(relative)),
	creator: creatorPackageState(WORKSPACE_CHECK_LAYOUT)
};

const WEB_CHECKOUT: Checkout = {
	discovered: new Set(
		await glob([...configDefaults.include], {
			dot: true,
			cwd: path.join(ROOT, 'apps/web'),
			ignore: [...sharedTestSettings.exclude, ...toolingTestSettings.exclude],
			expandDirectories: false
		})
	),
	creator: CHECKOUT.creator
};

describe('heavy suites of a checkout', () => {
	const all = HEAVY_TOOLING_SUITES.map((file, position) => ({ file, position }));
	const without = (...files: string[]) =>
		new Set(HEAVY_TOOLING_SUITES.filter((file) => !files.includes(file)));

	it('places every suite at its position when the creator and every suite are present', () => {
		expect(
			heavySuitesOf(HEAVY_TOOLING_SUITES, { discovered: without(), creator: 'present' })
		).toEqual({ placed: all, missing: [] });
	});

	it('leaves out the setup integration suite where setup removed it with the creator', () => {
		const { placed, missing } = heavySuitesOf(HEAVY_TOOLING_SUITES, {
			discovered: without(SETUP_INTEGRATION_SUITE),
			creator: 'absent'
		});
		expect(missing).toEqual([]);
		expect(placed).toEqual(all.filter(({ file }) => file !== SETUP_INTEGRATION_SUITE));
	});

	it('places a creator-owned suite that a checkout without the creator still has', () => {
		expect(
			heavySuitesOf(HEAVY_TOOLING_SUITES, { discovered: without(), creator: 'absent' })
		).toEqual({ placed: all, missing: [] });
	});

	it('reports a creator-owned suite that is missing beside the creator', () => {
		expect(
			heavySuitesOf(HEAVY_TOOLING_SUITES, {
				discovered: without(SETUP_INTEGRATION_SUITE),
				creator: 'present'
			}).missing
		).toEqual([SETUP_INTEGRATION_SUITE]);
	});

	it('reports a missing suite that the creator does not own', () => {
		const suite = 'scripts/static-checks.test.ts';
		expect(
			heavySuitesOf(HEAVY_TOOLING_SUITES, { discovered: without(suite), creator: 'absent' }).missing
		).toEqual([suite]);
	});
});

describe('heavy suite sequencer', () => {
	it('lists every static-checks suite and each named extra once', () => {
		const tooling = specs.filter(isTooling).map(relative);
		expect(new Set(HEAVY_TOOLING_SUITES).size, 'duplicate entries').toBe(
			HEAVY_TOOLING_SUITES.length
		);
		expect(HEAVY_TOOLING_SUITES.filter((file) => STATIC_CHECKS.test(file)).sort()).toEqual(
			tooling.filter((file) => STATIC_CHECKS.test(file)).sort()
		);
		expect(
			heavySuitesOf(HEAVY_TOOLING_SUITES, CHECKOUT).missing,
			'listed suites that are not tooling test files'
		).toEqual([]);
	});

	it('lists only tooling test files of the web app in its list', () => {
		expect(new Set(WEB_HEAVY_TOOLING_SUITES).size, 'duplicate entries').toBe(
			WEB_HEAVY_TOOLING_SUITES.length
		);
		expect(
			heavySuitesOf(WEB_HEAVY_TOOLING_SUITES, WEB_CHECKOUT).missing,
			'listed suites that are not web tooling test files'
		).toEqual([]);
	});

	it('deals the suites of the supplied list in its order', async () => {
		const toolingSpec = (file: string) =>
			specification(toolingTestSettings.name, path.resolve(ROOT, file).replaceAll('\\', '/'));
		const first = toolingSpec('scripts/first.test.ts');
		const second = toolingSpec('scripts/second.test.ts');
		const dealt = (order: TestSpecification[]) =>
			partition(heavySuiteSequencer(order.map(relative)), [first, second], 2);

		expect(await dealt([first, second])).toEqual([[first], [second]]);
		expect(await dealt([second, first])).toEqual([[second], [first]]);
	});

	describe.each(COUNTS)('with %i shards', (count) => {
		it('runs every tooling spec exactly once and spreads the heavy suites', async () => {
			const tooling = specs.filter(isTooling);
			const shards = await partition(HeavySuiteSequencer, tooling, count);
			const base = await partition(BaseSequencer, tooling, count);

			for (const [index, shard] of shards.entries()) {
				expect(shard.length, `shard ${index + 1} is empty`).toBeGreaterThan(0);
				expect(
					shard.filter(isHeavy).length,
					`heavy suites in shard ${index + 1}`
				).toBeLessThanOrEqual(Math.ceil(HEAVY_TOOLING_SUITES.length / count));
			}
			expect(shards.flat().every((spec) => tooling.includes(spec))).toBe(true);
			expect(shards.flat().map(key).sort()).toEqual(tooling.map(key).sort());
			const light = (spec: TestSpecification) => !isHeavy(spec);
			expect(keys(shards, light)).toEqual(keys(base, light));
		});

		it('deals the heavy suites to shards 1..n, then n..1, and so on', async () => {
			const shards = await partition(HeavySuiteSequencer, specs.filter(isTooling), count);
			const forward = Array.from({ length: count }, (_, index) => index + 1);
			const rounds = Math.ceil(HEAVY_TOOLING_SUITES.length / count);
			const expected = Array.from({ length: rounds }, (_, round) =>
				round % 2 === 0 ? forward : [...forward].reverse()
			).flat();
			const { placed } = heavySuitesOf(HEAVY_TOOLING_SUITES, CHECKOUT);
			const dealt = placed.map(
				({ file }) => shards.findIndex((shard) => shard.some((spec) => relative(spec) === file)) + 1
			);
			expect(dealt).toEqual(placed.map(({ position }) => expected[position]));
		});

		it('places app specs as BaseSequencer does, alone or mixed with tooling', async () => {
			const app = specs.filter((spec) => !isTooling(spec));
			const base = keys(await partition(BaseSequencer, app, count), () => true);
			expect(keys(await partition(HeavySuiteSequencer, app, count), () => true)).toEqual(base);

			const mixed = await partition(HeavySuiteSequencer, specs, count);
			expect(mixed.flat().map(key).sort()).toEqual(specs.map(key).sort());
			expect(keys(mixed, (spec) => !isTooling(spec))).toEqual(base);
			expect(keys(mixed, isTooling)).toEqual(
				keys(await partition(HeavySuiteSequencer, specs.filter(isTooling), count), () => true)
			);
		});
	});
});
