// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { backends, closeServers, current, json, old, runCli, serve, sha } from './e2e-ci.fixtures';
import { required } from './required';

const checkout = resolve(import.meta.dirname, '..');
afterEach(closeServers);

describe('workflow compatibility', () => {
	/** Evaluates only the expressions this test supplies; any other expression fails the test. */
	function evaluate(value: unknown, context: Record<string, string>): string {
		return String(value ?? '').replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) => {
			const key = expression.trim();
			if (!(key in context)) throw new Error(`Unresolved workflow expression: ${key}`);
			return required(context[key], `workflow expression ${key}`);
		});
	}

	it('runs both CF lanes through the strict build check before and after execution', async () => {
		type Step = {
			uses?: string;
			run?: string;
			with?: Record<string, unknown>;
			env?: Record<string, unknown>;
		};
		type Job = { env: Record<string, unknown>; steps: Step[]; outputs?: Record<string, unknown> };
		const workflow = parseYaml(
			readFileSync(join(checkout, '.github/workflows/e2e-preview-cf.yml'), 'utf8')
		) as { jobs: Record<'prepare' | 'exclusive' | 'public', Job> };
		const action = parseYaml(
			readFileSync(join(checkout, '.github/actions/e2e-run/action.yml'), 'utf8')
		) as {
			inputs: Record<string, { default?: string }>;
			runs: { steps: Step[] };
		};
		let served: Record<string, unknown> = {};
		const site = await serve((request, response) =>
			json(response, request.url === '/_app/version.json' ? { version: sha } : served)
		);
		const prepared: Record<string, string> = {
			url: site.origin,
			'convex-url': backends.convexUrl,
			'convex-site-url': backends.convexSiteUrl,
			'build-uuid': current,
			count: '2',
			matrix: '{"shard":[1,2]}',
			'backend-key': 'key'
		};
		const outputs = Object.keys(workflow.jobs.prepare.outputs ?? {});
		const context: Record<string, string> = {
			'github.event.check_run.head_sha || inputs.sha': sha,
			"needs.prepare.outputs.count == '1' && 'full' || 'exclusive'": 'exclusive',
			'matrix.shard': '1',
			'secrets.AUTH_E2E_TEST_SECRET': '',
			'secrets.CF_ACCESS_CLIENT_ID': '',
			'secrets.CF_ACCESS_CLIENT_SECRET': '',
			...Object.fromEntries(
				outputs.map((name) => [`needs.prepare.outputs.${name}`, prepared[name] ?? ''])
			)
		};
		const checks = (['exclusive', 'public'] as const).flatMap((lane) => {
			const job = workflow.jobs[lane];
			const step = job.steps.find((candidate) => candidate.uses === './.github/actions/e2e-run')!;
			const inputs = Object.fromEntries(
				Object.entries(action.inputs).map(([name, input]) => [
					`inputs.${name}`,
					name in (step.with ?? {}) ? evaluate(step.with![name], context) : (input.default ?? '')
				])
			);
			const jobEnv = Object.fromEntries(
				Object.entries(job.env).map(([name, value]) => [name, evaluate(value, context)])
			);
			return action.runs.steps
				.filter((candidate) => candidate.run?.startsWith('bun scripts/e2e-ci.ts '))
				.map((candidate) => ({
					lane,
					args: candidate.run!.trim().split(/\s+/).slice(2),
					env: {
						...jobEnv,
						...Object.fromEntries(
							Object.entries(candidate.env ?? {}).map(([name, value]) => [
								name,
								evaluate(value, inputs)
							])
						)
					}
				}));
		});
		expect(checks.map((entry) => entry.lane)).toEqual([
			'exclusive',
			'exclusive',
			'public',
			'public'
		]);
		const runAll = () => Promise.all(checks.map((entry) => runCli(entry.args, entry.env)));

		served = { ...backends, sourceSha: sha, buildUuid: current };
		for (const result of await runAll()) expect(result.code, result.output).toBe(0);
		// Same commit, same backends, but the alias now serves another build.
		served = { ...backends, sourceSha: sha, buildUuid: old };
		for (const result of await runAll()) {
			expect(result.code).not.toBe(0);
			expect(result.output).toContain('Preview build changed');
		}
	}, 30_000);

	it('waits for the selected revision before execution and never after it', async () => {
		const action = parseYaml(
			readFileSync(join(checkout, '.github/actions/e2e-run/action.yml'), 'utf8')
		) as { runs: { steps: Array<{ run?: string }> } };
		const [before, after] = action.runs.steps.flatMap(({ run }) =>
			run?.startsWith('bun scripts/e2e-ci.ts ') ? [run.trim().split(/\s+/).slice(2)] : []
		);
		const stale = 'f'.repeat(40);
		const earlier = { version: stale, sourceSha: stale, buildUuid: old };
		const selected = { version: sha, sourceSha: sha, buildUuid: current };
		const check = async (args: string[] | undefined, builds: Array<typeof selected>) => {
			let reads = 0;
			const site = await serve((request, response) => {
				const versionRead = request.url === '/_app/version.json';
				if (versionRead) reads++;
				const { version, ...identity } = required(
					builds[Math.max(Math.min(reads, builds.length) - 1, 0)],
					'served build'
				);
				json(response, versionRead ? { version } : { ...backends, ...identity });
			});
			const result = await runCli(required(args, 'identity check step'), {
				PUBLIC_SITE_URL: site.origin,
				PUBLIC_CONVEX_URL: backends.convexUrl,
				PUBLIC_CONVEX_SITE_URL: backends.convexSiteUrl,
				E2E_EXPECTED_SHA: sha,
				E2E_BUILD_UUID: current,
				E2E_METADATA_POLICY: 'cf-build'
			});
			return { ...result, reads };
		};
		const [lagging, moved, rebuilt, stuck] = await Promise.all([
			check(before, [earlier, selected]),
			check(after, [earlier, selected]),
			check(before, [{ ...selected, buildUuid: old }]),
			check(before, [earlier])
		]);
		expect(lagging.code, lagging.output).toBe(0);
		expect(lagging.reads).toBe(2);
		expect(lagging.output).toContain(`served {"version":"${stale}"}, expected ${sha}`);
		expect(moved.code).toBe(1);
		expect(moved.reads).toBe(1);
		expect(rebuilt.code).toBe(1);
		expect(rebuilt.reads).toBeGreaterThan(1);
		expect(rebuilt.output).toContain('Preview build changed');
		expect(stuck.code).toBe(1);
		expect(stuck.reads).toBeGreaterThan(1);
		expect(stuck.reads).toBeLessThanOrEqual(20);
		expect(stuck.output).toContain(`served {"version":"${stale}"}, expected ${sha}`);
	}, 30_000);
});
