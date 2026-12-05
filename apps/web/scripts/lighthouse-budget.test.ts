import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { scanStylesheet } from '@repo/ui/testing/src/components/ui/test-fixtures/tailwind-scan.ts';
import {
	ATTEMPT_MS,
	breaches,
	canChangeLanding,
	LIGHTHOUSE,
	lighthouseArgs,
	median,
	summarize,
	type FormFactorBudget,
	type Sample,
	waitForWarmServer,
	WARM_GATE
} from './lighthouse-budget';
import { testExecutable } from '@repo/tooling/testing/src/test-executable.ts';

const repoRoot = realpathSync(join(import.meta.dirname, '..'));
const run = promisify(execFile);
const SCAN_PREFIX = 'apps/web';
const SCANNED = /^(?!.*node_modules\/)/;

const sample = (score: number, fcp: number, cls = 0): Sample => ({
	score,
	metrics: {
		'first-contentful-paint': fcp,
		'largest-contentful-paint': fcp + 50,
		'total-blocking-time': 5,
		'cumulative-layout-shift': cls,
		'speed-index': 600
	}
});

const BUDGET: FormFactorBudget = {
	minScore: 99,
	max: {
		'first-contentful-paint': 500,
		'largest-contentful-paint': 550,
		'total-blocking-time': 50,
		'cumulative-layout-shift': 0.01,
		'speed-index': 1000
	}
};

describe('median', () => {
	it('takes the middle of an unsorted odd count and the mean of the middle pair otherwise', () => {
		expect(median([620, 352, 9000, 340, 387])).toBe(387);
		expect(median([4, 1, 3, 2])).toBe(2.5);
	});
});

describe('budget comparison', () => {
	it('passes medians at the limits even when one run breaches', () => {
		const runs = [sample(100, 350), sample(99, 500, 0.01), sample(97, 900, 0.0138)];
		expect(breaches(summarize(runs), BUDGET)).toEqual([]);
	});

	it('names each median beyond its limit', () => {
		const runs = [sample(98, 600), sample(97, 610), sample(100, 340)];
		expect(breaches(summarize(runs), BUDGET)).toEqual([
			'score 98 < 99',
			'FCP 600 ms > 500 ms',
			'LCP 650 ms > 550 ms'
		]);
	});
});

describe('canChangeLanding', () => {
	it('skips docs, other workflows, tests and fixtures', () => {
		expect(
			canChangeLanding([
				'docs/decisions/x.md',
				'README.md',
				'scripts/AGENTS.md',
				'apps/web/e2e/landing.spec.ts',
				'apps/web/scripts/lighthouse-budget.test.ts',
				'packages/create-saas-starter/test/cli.spec.ts',
				'scripts/__fixtures__/test-fixtures/a.json',
				'.github/workflows/static-checks.yml',
				'apps/web/src/lib/foo.test.ts',
				'packages/backend/convex/users.spec.ts',
				'apps/web/src/lib/test-fixtures/card.json'
			])
		).toBe(false);
	});

	it('audits everything Tailwind scans under src, and the audit workflow', async () => {
		const scan = await scanStylesheet(join(repoRoot, 'src/routes/layout.css'));
		const scanned = [...scan.files]
			.map((file) => posix.join(SCAN_PREFIX, relative(repoRoot, file)))
			.filter((file) => SCANNED.test(file));

		expect(scanned).toContain('apps/web/src/routes/+layout.svelte');
		expect(scanned.filter((file) => !canChangeLanding(['docs/x.md', file]))).toEqual([]);
		for (const file of [
			'apps/web/src/routes/layout.css',
			'apps/web/src/lib/content/about.md',
			'packages/backend/confect/users.spec.ts',
			'apps/web/src/lib/components/tables/test-fixtures/TableScrollHarness.svelte',
			'package.json',
			'apps/web/scripts/lighthouse-budget.ts',
			'apps/web/scripts/dev-test.ts',
			'apps/web/lighthouse-budget.json',
			'.github/workflows/e2e-preview-cf.yml'
		])
			expect(canChangeLanding(['docs/x.md', file])).toBe(true);
	});
});

describe('lighthouseArgs', () => {
	it('starts every audit on the origin of the audited page', () => {
		const url = 'https://preview.example/en';
		for (const formFactor of ['desktop', 'mobile'] as const) {
			const startPage = lighthouseArgs(url, formFactor, 'reports/run')
				.find((arg) => arg.startsWith('--blank-page='))
				?.slice('--blank-page='.length);
			expect(new URL(startPage ?? 'about:blank').origin).toBe(new URL(url).origin);
		}
	});
});

const BUN_DEFAULT_IDLE_SECONDS = 300;
const BUN_TIMER_PAD_SECONDS = 4;
const REGISTRY_REQUESTS_PER_ATTEMPT = 3;

const bunIdleSeconds = (setting: string | null) =>
	setting === null ? BUN_DEFAULT_IDLE_SECONDS : Number(setting) || Infinity;

const LIGHTHOUSE_STAND_IN = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = args.find((arg) => !arg.startsWith('--'));
const base = args.find((arg) => arg.startsWith('--output-path=')).slice('--output-path='.length);
const metrics = ['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index'];
fs.writeFileSync(base + '.report.html', '');
fs.writeFileSync(base + '.report.json', JSON.stringify({
	mainDocumentUrl: url,
	finalDisplayedUrl: url,
	categories: { performance: { score: 1 } },
	audits: Object.fromEntries(metrics.map((id) => [id, { numericValue: 0 }])),
	bunIdleTimeout: process.env.BUN_CONFIG_HTTP_IDLE_TIMEOUT ?? null
}));
`;

async function serveRegistry(name: string, version: string, tarball: Buffer) {
	const server = createServer((request, response) => {
		if (request.url?.endsWith('.tgz')) return void response.end(tarball);
		response.setHeader('content-type', 'application/json');
		response.end(
			JSON.stringify({
				name,
				'dist-tags': { latest: version },
				versions: {
					[version]: {
						name,
						version,
						bin: { [name]: 'cli.js' },
						dist: {
							tarball: `${origin}/${name}/-/${name}-${version}.tgz`,
							integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`
						}
					}
				},
				time: { [version]: '2020-01-01T00:00:00.000Z' }
			})
		);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return { origin, close: () => server.close() };
}

describe('audit attempt', () => {
	it('lets Bun retry a silent registry request twice before the attempt times out', async () => {
		const work = mkdtempSync(join(tmpdir(), 'lighthouse-budget-'));
		const [name = '', version = ''] = LIGHTHOUSE.split('@');
		const bun = testExecutable('bun');
		try {
			const pkg = join(work, 'package');
			mkdirSync(pkg);
			writeFileSync(
				join(pkg, 'package.json'),
				JSON.stringify({ name, version, bin: { [name]: 'cli.js' } })
			);
			writeFileSync(join(pkg, 'cli.js'), LIGHTHOUSE_STAND_IN);
			await run(bun, ['pm', 'pack', '--destination', work, '--quiet'], { cwd: pkg });
			const registry = await serveRegistry(
				name,
				version,
				readFileSync(join(work, `${name}-${version}.tgz`))
			);
			copyFileSync(join(repoRoot, 'lighthouse-budget.json'), join(work, 'lighthouse-budget.json'));
			const inherited = Object.entries(process.env).filter(
				([key]) => !key.toLowerCase().startsWith('npm_')
			);
			try {
				await run(
					bun,
					[
						join(repoRoot, 'scripts/lighthouse-budget.ts'),
						'--url',
						`${registry.origin}/`,
						'--runs',
						'1',
						'--out',
						'reports'
					],
					{
						cwd: work,
						timeout: 50_000,
						env: {
							...Object.fromEntries(inherited),
							BUN_CONFIG_HTTP_IDLE_TIMEOUT: '300',
							BUN_CONFIG_REGISTRY: `${registry.origin}/`,
							BUN_INSTALL_CACHE_DIR: join(work, 'cache'),
							TMPDIR: work
						}
					}
				);
			} finally {
				registry.close();
			}

			const { bunIdleTimeout }: { bunIdleTimeout: string | null } = JSON.parse(
				readFileSync(join(work, 'reports', 'desktop-1-1.report.json'), 'utf8')
			);
			expect(
				REGISTRY_REQUESTS_PER_ATTEMPT *
					(bunIdleSeconds(bunIdleTimeout) + BUN_TIMER_PAD_SECONDS) *
					1000
			).toBeLessThanOrEqual(ATTEMPT_MS);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});
});

describe('warm-up gate', () => {
	function server(answers: number[]) {
		let now = 0;
		const seen: number[] = [];
		const probe = async () => {
			const ms = answers[Math.min(seen.length, answers.length - 1)] ?? Number.POSITIVE_INFINITY;
			seen.push(ms);
			return ms;
		};
		const clock = {
			now: () => now,
			sleep: async (ms: number) => {
				now += ms;
			}
		};
		return { probe, clock, seen };
	}

	it('opens after five fast answers in a row and starts counting again after a slow one', async () => {
		const { probe, clock } = server([
			120,
			90,
			410,
			80,
			95,
			110,
			Number.POSITIVE_INFINITY,
			70,
			60,
			85,
			90,
			75
		]);
		expect(await waitForWarmServer(probe, WARM_GATE, clock)).toEqual({ warm: true, probes: 12 });
	});

	it('ignores a fast answer that arrives after the deadline', async () => {
		let now = 0;
		const clock = {
			now: () => now,
			sleep: async (ms: number) => {
				now += ms;
			}
		};
		const probe = async (timeLeftMs: number) => {
			now += Math.min(200, timeLeftMs + 100);
			return 200;
		};
		const outcome = await waitForWarmServer(probe, { ...WARM_GATE, timeoutMs: 2_900 }, clock);
		expect(outcome).toEqual({ warm: false, probes: 5, last: 200 });
	});

	it('reports the server unavailable when it stays slow until the deadline', async () => {
		const { probe, clock, seen } = server([290, 650]);
		const outcome = await waitForWarmServer(probe, WARM_GATE, clock);
		expect(outcome).toEqual({ warm: false, probes: seen.length, last: 650 });
		expect(clock.now()).toBeLessThanOrEqual(WARM_GATE.timeoutMs);
		expect(seen.length).toBe(WARM_GATE.timeoutMs / WARM_GATE.pauseMs);
	});
});
