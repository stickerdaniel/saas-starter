import {
	cpSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	APP_TYPES,
	CLI_TYPES,
	CONVEX_TYPES,
	TEMP_ROOT,
	indexOfInvocation,
	knipRuns,
	knipRunsByDirectory,
	knipRunsIn,
	knipSuite,
	readCommandLog,
	readCommandRuns,
	runChecker,
	runFixtureGit,
	stageRemoval,
	withKnipDirectories,
	type CommandInvocation
} from './__fixtures__/static-checks/knip-harness';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRETTIER_PROJECT: CommandInvocation = {
	command: 'bun',
	args: ['prettier', '--check', '--ignore-unknown', '.']
};
const ESLINT_PROJECT: CommandInvocation = {
	command: 'bun',
	args: ['eslint', '.', '--concurrency', '2']
};
const OXLINT: CommandInvocation = { command: 'bun', args: ['oxlint'] };
/** The whole-project lint commands a GitHub Actions lint run starts right after sync. */
const LINT_LINTERS: CommandInvocation[] = [ESLINT_PROJECT, OXLINT];
/** The knip runs of a knip scope, in step order. */
const KNIP_LINTERS = knipRunsIn([
	'apps/web',
	'packages/backend',
	'packages/ui',
	'packages/emails',
	'packages/product-config',
	'packages/tooling',
	'packages/eslint-plugin',
	'packages/create-saas-starter',
	''
]);
const PROJECT_LINTERS: CommandInvocation[] = [...LINT_LINTERS, ...KNIP_LINTERS];
/** Every checker clone links this repository's packages, so this is the clone's varlock. */
const INSTALLED_VARLOCK = (
	JSON.parse(readFileSync(path.join(ROOT, 'node_modules/varlock/package.json'), 'utf8')) as {
		version: string;
	}
).version;
// Default macOS and Windows volumes resolve a path regardless of letter case; most Linux ones do not.
const CASE_INSENSITIVE_TEMP = (() => {
	const probe = mkdtempSync(path.join(TEMP_ROOT, 'static-case-probe-'));
	try {
		writeFileSync(path.join(probe, 'case'), '');
		return existsSync(path.join(probe, 'CASE'));
	} finally {
		rmSync(probe, { recursive: true, force: true });
	}
})();

const suite = knipSuite();
const { createCheckerClone } = suite;

beforeAll(() => {
	suite.setUp();
}, 120_000);

afterAll(() => suite.tearDown());

describe('Knip static-check CLI behavior', { concurrent: false }, () => {
	it.each([
		['.github/workflows/called.yml', true],
		['.github/actions/setup/action.yml', true],
		['README.md', false]
	])(
		'lints every workflow when %s is named: %s',
		(file, lints) => {
			const checkout = createCheckerClone();
			try {
				const named = path.join(checkout.repository, file);
				mkdirSync(path.dirname(named), { recursive: true });
				writeFileSync(named, 'name: Fixture\n');
				const result = runChecker(checkout, ['--scope', 'lint', file]);

				expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
				const actionlint = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!).filter(
					({ args }) => args[1] === 'lint:workflows'
				);
				expect(actionlint).toEqual(
					lints ? [{ command: 'bun', args: ['run', 'lint:workflows'] }] : []
				);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('reports an honest no-op for a staged deletion that no type check covers', () => {
		const checkout = createCheckerClone();
		try {
			stageRemoval(checkout, 'apps/web/static/favicon.ico');
			const result = runChecker(checkout, ['--staged', '--scope', 'types']);
			const output = `${result.stdout}${result.stderr}`;
			const log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);

			expect(result.status, output).toBe(0);
			expect(output).toContain(
				'NO WORK: staged changes only delete paths absent from the final index.'
			);
			expect(log).not.toContainEqual(APP_TYPES);
			expect(log).not.toContainEqual(CONVEX_TYPES);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it.each(['a copy', 'a hard link to the destination'] as const)(
		'rejects a staged rename whose source path is still on disk as %s',
		(recreation) => {
			const checkout = createCheckerClone();
			const source = 'apps/web/src/lib/billing/checkout-result.ts';
			const destination = 'docs/checkout-result.txt';
			try {
				const original = readFileSync(path.join(checkout.repository, source));
				stageRemoval(checkout, source, destination);
				if (recreation === 'a copy') {
					writeFileSync(path.join(checkout.repository, source), original);
				} else {
					linkSync(
						path.join(checkout.repository, destination),
						path.join(checkout.repository, source)
					);
				}
				const result = runChecker(checkout, ['--staged', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(1);
				expect(output).toContain('Staged file contents differ from the worktree');
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	const REPLACEMENTS = [
		[
			'a file replaced by a directory of the same name',
			'apps/web/src/lib/billing/checkout-result.ts',
			'apps/web/src/lib/billing/checkout-result.ts/index.ts'
		],
		[
			'a directory replaced by a file of the same name',
			'apps/web/src/lib/billing/checkout-result.ts',
			'apps/web/src/lib/billing'
		]
	] as const;

	it.each(
		REPLACEMENTS.flatMap(
			([title, removed, added]) =>
				[
					[title, true, removed, added],
					[title, false, removed, added]
				] as const
		)
	)(
		'checks %s with the replacement staged: %s',
		(_title, staged, removed, added) => {
			const checkout = createCheckerClone();
			try {
				const original = readFileSync(path.join(checkout.repository, removed));
				stageRemoval(checkout, removed);
				mkdirSync(path.dirname(path.join(checkout.repository, added)), { recursive: true });
				writeFileSync(path.join(checkout.repository, added), original);
				if (staged) runFixtureGit(checkout.repository, ['add', '--', added]);
				const result = runChecker(checkout, ['--staged', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;

				if (staged) {
					expect(result.status, output).toBe(0);
					expect(output).not.toContain('Staged file contents differ from the worktree');
				} else {
					expect(result.status, output).toBe(1);
					expect(output).toContain('Staged file contents differ from the worktree');
				}
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it.skipIf(process.platform === 'win32').each([
		{ staged: true, shadowed: false },
		{ staged: false, shadowed: false },
		{ staged: true, shadowed: true }
	])(
		'checks a directory replaced by a symlink to a tracked copy, staged $staged, removed file shadowed by a directory $shadowed',
		({ staged, shadowed }) => {
			const checkout = createCheckerClone();
			const directory = 'apps/web/src/lib/billing';
			const copy = 'docs/billing';
			try {
				const repository = checkout.repository;
				cpSync(path.join(repository, directory), path.join(repository, copy), {
					recursive: true
				});
				if (shadowed) {
					const shadow = path.join(repository, copy, 'checkout-result.ts');
					rmSync(shadow);
					mkdirSync(shadow);
					writeFileSync(path.join(shadow, 'index.txt'), 'shadow\n');
				}
				runFixtureGit(repository, ['add', '--', copy]);
				runFixtureGit(repository, ['rm', '--quiet', '--cached', '-r', '--', directory]);
				rmSync(path.join(repository, directory), { recursive: true });
				symlinkSync('../../../../docs/billing', path.join(repository, directory));
				if (staged) runFixtureGit(repository, ['add', '--', directory]);
				const result = runChecker(checkout, ['--staged', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;

				if (staged) {
					expect(result.status, output).toBe(0);
					expect(output).not.toContain('Staged file contents differ from the worktree');
				} else {
					expect(result.status, output).toBe(1);
					expect(output).toContain('Staged file contents differ from the worktree');
				}
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it.skipIf(!CASE_INSENSITIVE_TEMP)(
		'accepts a case-only rename of a parent directory',
		() => {
			const checkout = createCheckerClone();
			try {
				const lib = path.join(checkout.repository, 'apps/web/src/lib');
				renameSync(path.join(lib, 'billing'), path.join(lib, 'Billing'));
				runFixtureGit(checkout.repository, [
					'rm',
					'--quiet',
					'--cached',
					'-r',
					'--',
					'apps/web/src/lib/billing'
				]);
				runFixtureGit(checkout.repository, ['add', '--', 'apps/web/src/lib/Billing']);
				const result = runChecker(checkout, ['--staged', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(0);
				expect(output).not.toContain('Staged file contents differ from the worktree');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it.skipIf(!CASE_INSENSITIVE_TEMP)(
		'accepts a case-only rename whose old spelling resolves to the new file',
		() => {
			const checkout = createCheckerClone();
			const source = 'apps/web/src/lib/billing/checkout-result.ts';
			try {
				stageRemoval(checkout, source, 'apps/web/src/lib/billing/Checkout-result.ts');
				expect(existsSync(path.join(checkout.repository, source))).toBe(true);
				const result = runChecker(checkout, ['--staged', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(0);
				expect(output).not.toContain('Staged file contents differ from the worktree');
				expect(
					readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
				).toContainEqual({ ...APP_TYPES, cwd: 'apps/web' });
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('returns before command dispatch when the staged index is empty', () => {
		const checkout = createCheckerClone();
		try {
			const result = runChecker(checkout, ['--staged', '--scope', 'lint']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
			expect(output).toContain('No staged files to check');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 30_000);

	/**
	 * Runs a full CI lint scope whose Prettier step takes 1.5 s. The recorder logs a command
	 * when it ends, so a linter started before that step is logged before Prettier.
	 */
	function runSlowFormatterLint(githubActions: boolean) {
		const checkout = createCheckerClone();
		checkout.env.GITHUB_ACTIONS = String(githubActions);
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
			...PRETTIER_PROJECT,
			status: 0,
			delayMs: 1_500
		});
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'lint']);
			const log = withKnipDirectories(
				readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
			);
			return {
				status: result.status,
				output: `${result.stdout}${result.stderr}`,
				order: [PRETTIER_PROJECT, ...LINT_LINTERS].map((invocation) =>
					indexOfInvocation(log, invocation)
				),
				knip: KNIP_LINTERS.map((invocation) => indexOfInvocation(log, invocation))
			};
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}

	it('starts no linter before its step in a full CI lint run outside GitHub Actions', () => {
		const { status, output, order } = runSlowFormatterLint(false);

		expect(status, output).toBe(0);
		expect(order.every((position) => position >= 0)).toBe(true);
		expect(order).toEqual(order.toSorted((left, right) => left - right));
	}, 45_000);

	// Early starts are POSIX-only, so on Windows the same run keeps every linter at its step.
	it('starts the project linters right after sync in a GitHub Actions lint run', () => {
		const { status, output, order, knip } = runSlowFormatterLint(true);
		const [prettier, ...linters] = order;
		const headers = ['Code formatting', 'ESLint', 'oxlint', 'Workspace graph'];

		expect(status, output).toBe(0);
		if (process.platform === 'win32') {
			expect(order).toEqual(order.toSorted((left, right) => left - right));
		} else {
			expect(linters.every((position) => position >= 0 && position < prettier!)).toBe(true);
		}
		const positions = headers.map((header) => output.indexOf(`. ${header}\n`));
		expect(positions).toEqual(positions.toSorted((left, right) => left - right));
		expect(knip).toEqual(KNIP_LINTERS.map(() => -1));
		expect(output).toContain('All checks passed!');
	}, 45_000);

	/**
	 * Runs a full CI knip scope whose first knip run takes 1.5 s. The recorder logs a command
	 * when it ends, so a knip run started beside the first one is logged before it.
	 */
	function runSlowFirstKnip(githubActions: boolean) {
		const checkout = createCheckerClone();
		checkout.env.GITHUB_ACTIONS = String(githubActions);
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
			command: 'bun',
			args: ['run', 'knip', '--no-progress'],
			cwd: 'apps/web',
			status: 0,
			delayMs: 1_500
		});
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'knip']);
			const log = withKnipDirectories(
				readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
			);
			return {
				status: result.status,
				output: `${result.stdout}${result.stderr}`,
				lint: LINT_LINTERS.map((invocation) => indexOfInvocation(log, invocation)),
				order: KNIP_LINTERS.map((invocation) => indexOfInvocation(log, invocation))
			};
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}

	it('runs the knip projects one after another outside GitHub Actions', () => {
		const { status, output, lint, order } = runSlowFirstKnip(false);

		expect(status, output).toBe(0);
		expect(lint).toEqual(LINT_LINTERS.map(() => -1));
		expect(order.every((position) => position >= 0)).toBe(true);
		expect(order).toEqual(order.toSorted((left, right) => left - right));
	}, 45_000);

	// Early starts are POSIX-only, so on Windows the same run keeps every knip run at its step.
	it('starts every knip project at once in a GitHub Actions knip run', () => {
		const { status, output, lint, order } = runSlowFirstKnip(true);
		const [first, ...rest] = order;

		expect(status, output).toBe(0);
		expect(lint).toEqual(LINT_LINTERS.map(() => -1));
		if (process.platform === 'win32') {
			expect(order).toEqual(order.toSorted((left, right) => left - right));
		} else {
			expect(rest.every((position) => position >= 0 && position < first!)).toBe(true);
		}
		expect(output).toContain('All checks passed!');
	}, 45_000);

	it.each([
		['staged mode', ['--ci', '--scope', 'knip', '--staged']],
		['an explicit file', ['--ci', '--scope', 'knip', 'README.md']]
	])(
		'rejects %s in a knip scope before any command runs',
		(_label, args) => {
			const checkout = createCheckerClone();
			try {
				const result = runChecker(checkout, args);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(1);
				expect(output).toContain('--scope knip only supports a full-project run');
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		30_000
	);

	it.each([['types'], ['format']])(
		'starts no lint command in a GitHub Actions %s scope',
		(scope) => {
			const checkout = createCheckerClone();
			checkout.env.GITHUB_ACTIONS = 'true';
			try {
				const result = runChecker(checkout, ['--ci', '--scope', scope]);
				const output = `${result.stdout}${result.stderr}`;
				const log = withKnipDirectories(
					readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
				);

				expect(result.status, output).toBe(0);
				expect(PROJECT_LINTERS.map((invocation) => indexOfInvocation(log, invocation))).toEqual(
					PROJECT_LINTERS.map(() => -1)
				);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	// The prose workers run only on POSIX; Windows checks prose inline.
	it.skipIf(process.platform === 'win32')(
		'keeps a prose file error received before another prose worker fails',
		() => {
			const checkout = createCheckerClone();
			checkout.env.GITHUB_ACTIONS = 'true';
			checkout.env.PROSE_WORKER_GATE = path.join(checkout.directory, 'prose-gate');
			writeFileSync(
				path.join(checkout.repository, 'scripts', 'english-policy', 'worker.ts'),
				"import '../__fixtures__/static-checks/prose-worker-fails-after-error.ts';\n"
			);
			try {
				const result = runChecker(checkout, ['--ci', '--scope', 'lint']);
				const output = `${result.stdout}${result.stderr}`;

				expect(output).toContain('Fatal error: Transient read failure for the first prose file');
				expect(output).not.toContain('All checks passed!');
				expect(result.status, output).toBe(1);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('propagates a knip failure and sanitizes its output', () => {
		const checkout = createCheckerClone();
		const escape = String.fromCharCode(0x1b);
		const bell = String.fromCharCode(0x07);
		const failing = { command: 'bun', args: ['run', 'knip', '--no-progress'], cwd: 'apps/web' };
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
			...failing,
			status: 23,
			stderr: `knip${escape}]0;fixture${bell}\n`
		});
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'knip']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(23);
			expect(knipRuns(checkout).filter(({ cwd }) => cwd === failing.cwd)).toEqual(
				knipRunsIn([failing.cwd])
			);
			expect(output).toContain('knipU+001B]0;fixtureU+0007');
			expect(output).toContain(`Command failed: bun ${failing.args.join(' ')}`);
			expect(output).not.toContain(escape);
			expect(output).not.toContain(bell);
			expect(output).not.toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('skips only creator checks for a completed generated project', () => {
		const checkout = createCheckerClone('absent');
		try {
			const result = runChecker(checkout, ['--ci']);
			const output = `${result.stdout}${result.stderr}`;
			expect(result.status, output).toBe(0);
			expect(knipRunsByDirectory(checkout)).toEqual(
				knipRunsIn([
					'',
					'apps/web',
					'infra',
					'packages/backend',
					'packages/emails',
					'packages/eslint-plugin',
					'packages/product-config',
					'packages/tooling',
					'packages/ui'
				])
			);
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).not.toContainEqual(CLI_TYPES);
			expect(output).toContain(
				'create-saas-starter knip skipped — creator package removed by setup'
			);
			expect(output).toContain('cli-types        skipped — creator package removed by setup');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('rejects a partially removed child before any command dispatch', () => {
		const checkout = createCheckerClone('inconsistent');
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			expect(result.status).toBe(1);
			expect(`${result.stdout}${result.stderr}`).toContain('child package.json is missing');
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	// The clone links the real packages. Its lockfile is the real one with only the varlock
	// resolution replaced, so the installed version alone decides the verdict.
	function runWithLockedVarlock(locked: string) {
		const checkout = createCheckerClone();
		try {
			const lockfile = readFileSync(path.join(ROOT, 'bun.lock'), 'utf8').replace(
				/("varlock": \["varlock@)[^"]+"/,
				`$1${locked}"`
			);
			expect(lockfile).toContain(`"varlock": ["varlock@${locked}"`);
			writeFileSync(path.join(checkout.repository, 'bun.lock'), lockfile);
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			return {
				status: result.status,
				output: `${result.stdout}${result.stderr}`,
				log: readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)
			};
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}

	it.each([
		['refuses the types scope', ['--ci', '--scope', 'types'], 1],
		['refuses the knip scope', ['--ci', '--scope', 'knip'], 1],
		['refuses a named file of it', ['--scope', 'types', 'infra/stage.ts'], 1],
		['checks a named file outside it', ['--scope', 'types', 'scripts/terminal-output.ts'], 0]
	])(
		'%s while infra/ has a lockfile and only the build info of tsc in node_modules',
		(_case, args, status) => {
			const checkout = createCheckerClone();
			try {
				writeFileSync(path.join(checkout.repository, 'infra', 'bun.lock'), '');
				mkdirSync(path.join(checkout.repository, 'infra/node_modules/.cache'), { recursive: true });
				const result = runChecker(checkout, args);
				const output = `${result.stdout}${result.stderr}`;
				expect(result.status, output).toBe(status);
				expect(output.includes('bun install --frozen-lockfile --cwd infra')).toBe(status === 1);
				const commands = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);
				expect(commands.length === 0).toBe(status === 1);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('checks a project that dropped infra/', () => {
		const checkout = createCheckerClone();
		try {
			stageRemoval(checkout, 'infra/package.json');
			stageRemoval(checkout, 'infra/stage.ts');
			const result = runChecker(checkout, ['--ci']);
			expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
			const commands = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);
			expect(commands.filter(({ args }) => args.includes('--cwd'))).toEqual([]);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('refuses a varlock install that bun.lock does not resolve before sync', () => {
		const { status, output, log } = runWithLockedVarlock(`${INSTALLED_VARLOCK}-locked`);

		expect(status, output).toBe(1);
		expect(output).toContain(
			`node_modules has varlock ${INSTALLED_VARLOCK}, but bun.lock resolves varlock ${INSTALLED_VARLOCK}-locked.`
		);
		expect(output).toContain('bun install --frozen-lockfile');
		// The sync would have rewritten the tracked typings with the stale version.
		expect(log).toEqual([]);
	}, 45_000);

	it('runs with the varlock version bun.lock resolves', () => {
		const { status, output } = runWithLockedVarlock(INSTALLED_VARLOCK);

		expect(status, output).toBe(0);
		expect(output).toContain('All checks passed!');
	}, 45_000);
});
