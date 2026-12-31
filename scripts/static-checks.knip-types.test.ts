import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	APP_TYPES,
	BUN,
	CLI_KNIP,
	CLI_TYPES,
	CONVEX_TYPES,
	knipRunsByDirectory,
	knipRunsIn,
	knipSuite,
	readCommandLog,
	runChecker,
	type CheckerClone
} from './__fixtures__/static-checks/knip-harness';
import type { CheckLayout } from './static-checks';

const suite = knipSuite();
const { createCheckerClone } = suite;

beforeAll(() => {
	suite.setUp();
}, 120_000);

afterAll(() => suite.tearDown());

describe('Knip static-check CLI behavior', { concurrent: false }, () => {
	it.each([
		['a double-quoted invocation', 'bun run "test:cli"'],
		['a single-quoted invocation', "bun run 'test:cli'"],
		['a shorthand invocation', 'bun test:cli'],
		['a split-quoted suffix', 'bun run test:"cli"'],
		['a split-quoted prefix', 'bun run "test":cli'],
		['an escaped separator', 'bun run test\\:cli'],
		['a split-quoted child directory', 'bun run --cwd packages/"create-saas-starter" build'],
		['a split-quoted child suffix', 'bun run --cwd packages/create-saas-"starter" build']
	])(
		'rejects a removed creator still referenced by %s before command dispatch',
		(_label, command) => {
			const checkout = createCheckerClone('absent', { scripts: { 'retry-cli': command } });
			try {
				const result = runChecker(checkout, ['--ci', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;
				expect(result.status, output).toBe(1);
				expect(output).toContain('Inconsistent creator package');
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it.each(['test:cli:app', 'test:cli-app'])(
		'keeps a removed creator absent beside the distinct custom script %s',
		(name) => {
			const checkout = createCheckerClone('absent', {
				scripts: { [name]: 'echo app', custom: `bun run ${name}` }
			});
			try {
				const result = runChecker(checkout, ['--ci', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;
				expect(result.status, output).toBe(0);
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).not.toContainEqual(
					CLI_TYPES
				);
				expect(output).toContain('cli-types        skipped — creator package removed by setup');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it.each([
		'curl https://example.invalid/?label=test:cli',
		'FOO=test:cli bun scripts/app-task.ts',
		'bun run --cwd packages/create-saas-starter+docs build',
		'echo test:cli',
		'printf test:cli'
	])(
		'keeps a removed creator absent beside the unrelated command %s',
		(command) => {
			const checkout = createCheckerClone('absent', { scripts: { custom: command } });
			try {
				const result = runChecker(checkout, ['--ci', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;
				expect(result.status, output).toBe(0);
				expect(output).toContain('cli-types        skipped — creator package removed by setup');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it.each([
		['null', '{"name":"create-saas-starter","scripts":null}\n'],
		['an array', '{"name":"create-saas-starter","scripts":[]}\n'],
		['a non-string command', '{"name":"create-saas-starter","scripts":{"knip":1}}\n']
	])(
		'rejects child scripts that are %s before command dispatch',
		(_label, childManifest) => {
			const checkout = createCheckerClone('present', { childManifest });
			try {
				const result = runChecker(checkout, ['--ci', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;
				expect(result.status, output).toBe(1);
				expect(output).toContain('child package.json is malformed');
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	type CreatorScripts = Pick<
		CheckLayout['owners']['create-saas-starter'],
		'rootScripts' | 'ownScripts'
	>;

	function creatorStateWith(checkout: CheckerClone, creator: Partial<CreatorScripts>) {
		const driver = path.join(checkout.repository, 'creator-state.ts');
		writeFileSync(
			driver,
			[
				"import { creatorPackageState } from './scripts/static-checks';",
				"import { WORKSPACE_CHECK_LAYOUT } from './scripts/workspace-check-layout';",
				'const { owners } = WORKSPACE_CHECK_LAYOUT;',
				`const creator = { ...owners['create-saas-starter'], ...${JSON.stringify(creator)} };`,
				"const layout = { ...WORKSPACE_CHECK_LAYOUT, owners: { ...owners, 'create-saas-starter': creator } };",
				'console.log(creatorPackageState(layout));',
				''
			].join('\n')
		);
		const result = spawnSync(BUN, [driver], {
			cwd: checkout.repository,
			env: checkout.env,
			encoding: 'utf8'
		});
		return {
			status: result.status,
			stdout: result.stdout,
			output: `${result.stdout}${result.stderr}`
		};
	}

	it('accepts the creator scripts where the workspace layout keeps them', () => {
		const checkout = createCheckerClone('present');
		try {
			const result = creatorStateWith(checkout, {});
			expect(result.status, result.output).toBe(0);
			expect(result.stdout).toBe('present\n');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('rejects a creator manifest without one of the scripts its layout keeps there', () => {
		const creator = {
			rootScripts: [],
			ownScripts: ['typecheck', 'test', 'build', 'test:packed']
		} satisfies CreatorScripts;
		const checkout = createCheckerClone('present', {
			rootScripts: creator.rootScripts,
			childManifest:
				'{"name":"create-saas-starter","scripts":{"typecheck":"tsc --noEmit","test":"vitest run","test:packed":"bun scripts/test-packed.ts","knip":"knip"}}\n'
		});
		try {
			const result = creatorStateWith(checkout, creator);
			expect(result.status, result.output).toBe(1);
			expect(result.output).toContain(
				'Inconsistent creator package: its package.json lacks the scripts build.'
			);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('propagates a create-saas-starter Knip failure', () => {
		const checkout = createCheckerClone();
		checkout.env.GITHUB_ACTIONS = 'false';
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...CLI_KNIP, status: 24 });
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'knip']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(24);
			expect(knipRunsByDirectory(checkout)).toEqual(
				knipRunsIn([
					'',
					'apps/web',
					'infra',
					'packages/backend',
					'packages/create-saas-starter',
					'packages/emails',
					'packages/eslint-plugin',
					'packages/product-config',
					'packages/tooling',
					'packages/ui'
				])
			);
			expect(output).toContain('Command failed: bun run knip --no-progress');
			expect(output).not.toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);
});

// Every recorded type check below exits 0, which is what the real svelte-check does for a
// standalone module: its tsconfig never reads the file, so it cannot report the error in it.
describe('type checks of the packages that import a named file', { concurrent: false }, () => {
	it.each([
		['the app', { ...APP_TYPES, cwd: 'apps/web' }],
		['a Convex function', { ...CONVEX_TYPES, cwd: 'packages/backend' }]
	] as const)(
		'fails a run over a shared package file that breaks %s',
		(_label, typecheck) => {
			const checkout = createCheckerClone();
			checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...typecheck, status: 1 });
			const shared = 'packages/product-config/src/probe.ts';
			try {
				const file = path.join(checkout.repository, shared);
				mkdirSync(path.dirname(file), { recursive: true });
				writeFileSync(file, 'export const probe = 1;\n');
				const result = runChecker(checkout, ['--ci', '--scope', 'types', shared]);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(1);
				expect(output).toContain(`Command failed: bun ${typecheck.args.join(' ')}`);
				expect(output).not.toContain('All checks passed!');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);
});

// Only the checker's own question to TypeScript can tell the named file was not checked (#929).
describe('type project coverage of named files', { concurrent: false }, () => {
	const STANDALONE = 'apps/web/type-coverage-probe.ts';
	const COVERED = 'apps/web/src/lib/billing/checkout-result.ts';

	function writeStandaloneModule(checkout: CheckerClone): void {
		writeFileSync(
			path.join(checkout.repository, STANDALONE),
			"export const count: number = 'wrong';\n"
		);
	}

	it.each([
		['alone', [STANDALONE]],
		['beside a covered file', [STANDALONE, COVERED]]
	] as const)(
		'fails a types run naming a standalone module %s',
		(_label, files) => {
			const checkout = createCheckerClone();
			try {
				writeStandaloneModule(checkout);
				const result = runChecker(checkout, ['--ci', '--scope', 'types', ...files]);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(1);
				expect(output).toContain(
					`1 named source file(s) are read by no type-checked TypeScript project: "${STANDALONE}"`
				);
				expect(output).not.toContain('All checks passed!');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	// No type route claims a .mts file, so only the coverage question can see it: beside a
	// routed file, svelte-check starts and the run would otherwise pass.
	it('fails a types run naming a module no route claims beside a covered file', () => {
		const checkout = createCheckerClone();
		const module = 'apps/web/src/lib/type-coverage-probe.mts';
		try {
			writeFileSync(
				path.join(checkout.repository, module),
				"export const count: number = 'wrong';\n"
			);
			const result = runChecker(checkout, ['--ci', '--scope', 'types', module, COVERED]);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(1);
			expect(output).toContain(
				`1 named source file(s) are read by no type-checked TypeScript project: "${module}"`
			);
			expect(output).not.toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('passes a types run naming only a file the app project includes', () => {
		const checkout = createCheckerClone();
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types', COVERED]);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toContainEqual(APP_TYPES);
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	// svelte-check reports errors in every module its project imports, not only in the files
	// its tsconfig includes: vite.config.ts pulls scripts/dev-ports.ts into the app program.
	// The relay sits outside every include list, so only a program that parses repository
	// files it reached by import can see the probe.
	it('passes a types run naming a module that a project file imports', () => {
		const checkout = createCheckerClone();
		try {
			writeStandaloneModule(checkout);
			writeFileSync(
				path.join(checkout.repository, 'apps/web/type-coverage-relay.ts'),
				"export { count } from './type-coverage-probe';\n"
			);
			writeFileSync(
				path.join(checkout.repository, 'apps/web/src/lib/type-coverage-importer.ts'),
				"export { count } from '../../type-coverage-relay';\n"
			);
			const result = runChecker(checkout, ['--ci', '--scope', 'types', STANDALONE]);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toContainEqual(APP_TYPES);
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	// The checker names a link by its target, while TypeScript lists the link under its own
	// name when the project includes it. Creating a file link needs privileges on Windows.
	it.skipIf(process.platform === 'win32')(
		'passes a types run naming a link the app project includes',
		() => {
			const checkout = createCheckerClone();
			const link = 'apps/web/src/lib/type-coverage-link.ts';
			try {
				writeStandaloneModule(checkout);
				symlinkSync('../../type-coverage-probe.ts', path.join(checkout.repository, link));
				const result = runChecker(checkout, ['--ci', '--scope', 'types', link]);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(0);
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toContainEqual(APP_TYPES);
				expect(output).toContain('All checks passed!');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);
});
