// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
	backends,
	closeServers,
	json,
	runCli,
	serve,
	sha,
	uuid
} from '../apps/web/scripts/e2e-ci.fixtures';
import { required } from '../packages/tooling/src/required';

const checkout = resolve(import.meta.dirname, '..');
afterEach(closeServers);
// The pre-execution wait passes on the first matching sample and stops sampling after 10 s.
const firstMatch = { E2E_REVISION_WAIT_MS: '10000', E2E_REVISION_STABLE_MS: '0' };

type Step = {
	uses?: string;
	run?: string;
	'working-directory'?: string;
	with?: Record<string, unknown>;
	env?: Record<string, unknown>;
};

const action = parseYaml(
	readFileSync(join(checkout, '.github/actions/e2e-run/action.yml'), 'utf8')
) as { inputs: Record<string, { default?: string }>; runs: { steps: Step[] } };

describe('workflow compatibility', () => {
	/** Evaluates only the expressions this test supplies; any other expression fails the test. */
	function evaluate(value: unknown, context: Record<string, string>): string {
		return String(value ?? '').replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) => {
			const key = expression.trim();
			if (!(key in context)) throw new Error(`Unresolved workflow expression: ${key}`);
			return required(context[key], `workflow expression ${key}`);
		});
	}

	it('runs both lanes through the version check before and after execution', async () => {
		type Job = { env: Record<string, unknown>; steps: Step[] };
		const workflow = parseYaml(
			readFileSync(join(checkout, '.github/workflows/deploy-stage.yml'), 'utf8')
		) as { jobs: Record<'exclusive' | 'public', Job> };
		const versionId = uuid('c');
		let served: Record<string, unknown> = {};
		const site = await serve((request, response) =>
			json(response, request.url === '/_app/version.json' ? { version: sha } : served)
		);
		const context: Record<string, string> = {
			'inputs.sha': sha,
			'needs.deploy.outputs.site-url': site.origin,
			'needs.deploy.outputs.convex-url': backends.convexUrl,
			'needs.deploy.outputs.convex-site-url': backends.convexSiteUrl,
			'needs.deploy.outputs.version-id': versionId,
			'needs.deploy.outputs.count': '2',
			"needs.deploy.outputs.count == '1' && 'full' || 'exclusive'": 'exclusive',
			'matrix.shard': '1',
			"vars.E2E_FULL_SUITE == 'selfhost'": 'false',
			'secrets.AUTH_E2E_TEST_SECRET': '',
			'secrets.CF_ACCESS_CLIENT_ID': '',
			'secrets.CF_ACCESS_CLIENT_SECRET': ''
		};
		const checks = (['exclusive', 'public'] as const).flatMap((lane) => {
			const job = workflow.jobs[lane];
			const step = required(
				job.steps.find((candidate) => candidate.uses === './.github/actions/e2e-run'),
				`${lane} e2e-run step`
			);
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
				.filter((candidate) => candidate.run?.startsWith('bun apps/web/scripts/e2e-ci.ts '))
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
		const runAll = () =>
			Promise.all(checks.map((entry) => runCli(entry.args, { ...entry.env, ...firstMatch })));

		served = { ...backends, versionId };
		for (const result of await runAll()) expect(result.code, result.output).toBe(0);
		served = { ...backends, versionId: uuid('b') };
		for (const result of await runAll()) {
			expect(result.code).not.toBe(0);
			expect(result.output).toContain('Preview version changed');
		}
	}, 30_000);

	it('waits for the deployed version before execution and never after it', async () => {
		const [before, after] = action.runs.steps.flatMap(({ run }) =>
			run?.startsWith('bun apps/web/scripts/e2e-ci.ts ') ? [run.trim().split(/\s+/).slice(2)] : []
		);
		const stale = 'f'.repeat(40);
		const earlier = { version: stale, versionId: uuid('b') };
		const deployed = { version: sha, versionId: uuid('c') };
		const check = async (args: string[] | undefined, versions: Array<typeof deployed>) => {
			let reads = 0;
			const site = await serve((request, response) => {
				const versionRead = request.url === '/_app/version.json';
				if (versionRead) reads++;
				const { version, ...identity } = required(
					versions[Math.max(Math.min(reads, versions.length) - 1, 0)],
					'served version'
				);
				json(response, versionRead ? { version } : { ...backends, ...identity });
			});
			const result = await runCli(required(args, 'identity check step'), {
				PUBLIC_SITE_URL: site.origin,
				PUBLIC_CONVEX_URL: backends.convexUrl,
				PUBLIC_CONVEX_SITE_URL: backends.convexSiteUrl,
				E2E_EXPECTED_SHA: sha,
				E2E_VERSION_ID: deployed.versionId,
				...firstMatch
			});
			return { ...result, reads };
		};
		const [lagging, moved, redeployed, stuck] = await Promise.all([
			check(before, [earlier, deployed]),
			check(after, [earlier, deployed]),
			check(before, [{ ...deployed, versionId: uuid('d') }]),
			check(before, [earlier])
		]);
		expect(lagging.code, lagging.output).toBe(0);
		expect(lagging.reads).toBe(2);
		expect(moved.code).toBe(1);
		expect(moved.reads).toBe(1);
		expect(redeployed.code).toBe(1);
		expect(redeployed.reads).toBeGreaterThan(1);
		expect(redeployed.output).toContain('Preview version changed');
		expect(stuck.code).toBe(1);
		expect(stuck.reads).toBeGreaterThan(1);
		expect(stuck.reads).toBeLessThanOrEqual(20);
	}, 30_000);
});

describe('self-hosted verdict', () => {
	const steps = (
		parseYaml(readFileSync(join(checkout, '.github/workflows/selfhost-rehearsal.yml'), 'utf8')) as {
			jobs: Record<string, { steps: Step[] }>;
		}
	).jobs['selfhost-preview']!.steps;
	const written = (list: boolean) =>
		required(
			action.runs.steps.find(
				(step) => step.env?.PLAYWRIGHT_JSON_OUTPUT_NAME && step.run?.includes('--list') === list
			),
			list ? 'inventory step' : 'execution step'
		);
	const reportPath = (step: Step) =>
		join(
			required(step['working-directory'], 'report directory'),
			String(step.env!.PLAYWRIGHT_JSON_OUTPUT_NAME)
		);
	const report = (status: string, results: Array<{ status: string }>) => ({
		suites: [
			{
				specs: [
					{
						id: '63c6853c023212b1ac80-756bdec605de07e85021',
						tests: [{ projectName: 'chromium', expectedStatus: 'passed', status, results }]
					}
				]
			}
		],
		errors: []
	});

	function verdict(results: ReturnType<typeof report>) {
		const work = mkdtempSync(join(tmpdir(), 'selfhost-verdict-'));
		try {
			mkdirSync(join(work, 'apps/web'), { recursive: true });
			symlinkSync(join(checkout, 'apps/web/scripts'), join(work, 'apps/web/scripts'));
			writeFileSync(join(work, reportPath(written(true))), JSON.stringify(report('skipped', [])));
			writeFileSync(join(work, reportPath(written(false))), JSON.stringify(results));
			const suite = steps.findIndex((step) => step.uses === './.github/actions/e2e-run');
			const reconcile = steps.findIndex((step) => step.run?.includes('e2e-ci.ts reconcile'));
			expect(suite).toBeGreaterThanOrEqual(0);
			expect(reconcile).toBeGreaterThan(suite);
			let output = '';
			for (const step of steps.slice(suite + 1, reconcile + 1)) {
				if (!step.run) continue;
				const result = spawnSync(
					'bash',
					['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run],
					{ cwd: work, encoding: 'utf8' }
				);
				output = result.stdout + result.stderr;
				if (result.status !== 0) return { code: result.status, output };
			}
			return { code: 0, output };
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}

	it('reconciles the reports its own run wrote while the artifact list is still empty', () => {
		const passed = verdict(report('expected', [{ status: 'passed' }]));
		expect(passed.code, passed.output).toBe(0);
		expect(JSON.parse(passed.output)).toEqual({ cases: 1, skipped: 0, retries: 0 });
		const failed = verdict(report('unexpected', [{ status: 'failed' }]));
		expect(failed.code).not.toBe(0);
		expect(failed.output).toContain('Case did not pass');
	}, 30_000);
});
