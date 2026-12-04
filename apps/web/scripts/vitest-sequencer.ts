import * as path from 'node:path';
import { BaseSequencer, type TestSequencerConstructor, type TestSpecification } from 'vitest/node';
import { toolingTestSettings } from '#repo/tooling/src/vitest-settings.ts';

export const HEAVY_TOOLING_SUITES = [
	'scripts/playwright-selection.test.ts',
	'scripts/third-party-licenses/kit-build.test.ts'
];

/**
 * The 0-based shard of the heavy suite at `position` when the list is dealt in snake order:
 * positions 0..n-1 go to shards 1..n, the next n back to shards n..1, and so on, so the
 * slowest suite of one round shares its shard with the fastest of the next.
 */
function snakeShard(position: number, count: number): number {
	const offset = position % count;
	return Math.floor(position / count) % 2 === 0 ? offset : count - 1 - offset;
}

/**
 * Shards like `BaseSequencer`, except that the heavy tooling suites are dealt over the shards
 * in snake order of `heavySuites`. The SHA-1 path placement of `BaseSequencer` put
 * two or three heavy suites into one tooling shard, which then set the time of the whole
 * check. Every other file keeps the shard `BaseSequencer` gives it within its own project.
 */
export function heavySuiteSequencer(heavySuites: readonly string[]): TestSequencerConstructor {
	const heavyPositions = new Map(heavySuites.map((file, position) => [file, position]));
	return class HeavySuiteSequencer extends BaseSequencer {
		override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
			const { root, shard } = this.ctx.config;
			if (!shard) throw new Error('Vitest calls shard() only with --shard');
			const isTooling = (spec: TestSpecification) => spec.project.name === toolingTestSettings.name;
			const heavyPosition = (spec: TestSpecification) =>
				heavyPositions.get(path.relative(root, spec.moduleId).replaceAll('\\', '/'));

			const tooling = files.filter(isTooling);
			const others = await super.shard(files.filter((spec) => !isTooling(spec)));
			const light = (await super.shard(tooling)).filter(
				(spec) => heavyPosition(spec) === undefined
			);
			const heavy = tooling.filter((spec) => {
				const position = heavyPosition(spec);
				return position !== undefined && snakeShard(position, shard.count) === shard.index - 1;
			});
			return [...others, ...light, ...heavy];
		}
	};
}

export const HeavySuiteSequencer = heavySuiteSequencer(HEAVY_TOOLING_SUITES);
