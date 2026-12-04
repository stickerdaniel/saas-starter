import { describe, expect, it } from 'vitest';
import {
	codeLines,
	commandProblems,
	runLines,
	toolProblems,
	type Surface
} from './command-surface.ts';

const FILES = new Set(['apps/web/scripts/deploy.ts']);
const SURFACE: Surface = {
	manifests: [
		{ directory: '', name: 'saas-starter', scripts: { test: 'bun run test:root' } },
		{ directory: 'apps/web', name: '@repo/web', scripts: { build: 'vite build' } },
		{ directory: 'packages/emails', name: '@repo/emails', scripts: { 'build:emails': 'bun x' } }
	],
	isFile: (relative) => FILES.has(relative),
	isDirectory: (relative) => relative === 'apps/web'
};
const fenced = (...lines: string[]) => ['```sh', ...lines, '```'].join('\n');

describe('commandProblems', () => {
	it('fails a stranded flat path and names the rewrite', () => {
		expect(commandProblems('guide.md', fenced('bun scripts/deploy.ts'), SURFACE)).toEqual([
			{
				where: 'guide.md:2',
				problem:
					'bun scripts/deploy.ts names no file from the root; rewrite to bun apps/web/scripts/deploy.ts'
			}
		]);
	});

	it('accepts a moved path, a cd line and a Root directory row', () => {
		expect(commandProblems('guide.md', 'Run `bun apps/web/scripts/deploy.ts`.', SURFACE)).toEqual(
			[]
		);
		expect(
			commandProblems(
				'guide.md',
				fenced('cd apps/web', 'bun scripts/deploy.ts', 'bun run build'),
				SURFACE
			)
		).toEqual([]);
		expect(
			commandProblems(
				'guide.md',
				fenced('cd apps/web && bun scripts/deploy.ts', 'bun run build'),
				SURFACE
			)
		).toEqual([]);
		expect(
			commandProblems(
				'guide.md',
				'| Root directory | `apps/web` |\n| Build command | `bun scripts/deploy.ts` |',
				SURFACE
			)
		).toEqual([]);
	});

	it('keeps the root for a cd into a directory that does not exist', () => {
		expect(commandProblems('guide.md', fenced('cd apps/gone', 'bun run build'), SURFACE)).toEqual([
			{
				where: 'guide.md:3',
				problem:
					'bun run build names no script of the root; rewrite to bun run --filter @repo/web build'
			}
		]);
	});

	it('fails a script that only a workspace defines and names its owner form', () => {
		expect(commandProblems('guide.md', 'Run `bun run build:emails`.', SURFACE)).toEqual([
			{
				where: 'guide.md:1',
				problem:
					'bun run build:emails names no script of the root; rewrite to bun run --filter @repo/emails build:emails'
			}
		]);
	});

	it('reads --filter and --cwd, and accepts a glob filter', () => {
		expect(
			commandProblems(
				'guide.md',
				'bun run --filter @repo/web build\nbun run --cwd apps/web build\nbun run --filter "./packages/*" build',
				SURFACE
			)
		).toEqual([]);
	});
});

describe('toolProblems', () => {
	it('fails a direct Vitest invocation in a workflow step and a guide, and passes a script', () => {
		expect(toolProblems('workflow.yml', ['bunx vitest --run scripts/a.test.ts'])).toHaveLength(1);
		expect(
			toolProblems('workflow.yml', ['FOO=1 bun vitest --config vitest.tooling.config.ts --run'])
		).toHaveLength(1);
		expect(toolProblems('guide.md', codeLines(fenced('bun run test:root # runs vitest')))).toEqual(
			[]
		);
	});

	it('reads every run line of a workflow and only fenced lines of a guide', () => {
		const workflow = { jobs: { a: { steps: [{ run: 'bun install\nbunx tsc' }, { uses: 'x' }] } } };
		expect(runLines(workflow)).toEqual(['bun install', 'bunx tsc']);
		expect(codeLines(`bunx tsc\n${fenced('bunx tsc')}`)).toEqual(['', '', 'bunx tsc', '']);
	});
});
