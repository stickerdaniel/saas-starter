/**
 * Builds a project from the tracked tree in a temporary copy and checks it like CI does.
 *
 * Usage: bun scripts/check-reduced-export.ts [--created-project]
 *
 * Without a flag, the copy gets the exporter, a non-frozen install that reconciles bun.lock, a frozen install,
 * Confect codegen, the backend inventory, the clean-output check of the codegen, the lint scope,
 * the knip scope, the types scope and the build. The check fails when a step fails, when the
 * stage workflow of the copy would run a job or step on a path the sets removed,
 * when the backend inventory of the copy differs from the full tree's minus the entries the sets
 * remove, or when the copy differs from the full tree outside the export contract: every tracked
 * path of the removed sets is gone, and of the other tracked files only `contractFiles` may
 * change their content, none its mode.
 *
 * With `--created-project`, the copy gets `bun run setup` with a name, an operator and no docs, as
 * the creator passes them for a project with tests, the creator's install steps for the tree's
 * setup version, every tooling test under `vitest.tooling.config.ts`, the web tests that render
 * or read the values setup writes, and the deploy stack tests. No E2E file may name the template
 * brand or operator.
 */
import { spawnSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { profileJobs, profileViolations } from './deploy-workflows';
import { deletePathSets, reduceManifest, trackedFiles } from './export-profile';
import {
	inPathSets,
	type PathSetName,
	type WorkspaceRoot
} from '../packages/tooling/src/path-sets';
import { LEGAL_CONFIG } from '../packages/product-config/src/config/legal.ts';
import { SETUP_LAYOUTS, setupLayoutOf, type TemplateSetupVersion } from './template-setup';
import { inventoryViolations, type Inventory } from './inventory-violations';

const sets: readonly PathSetName[] = ['tests'];
const { tree } = SETUP_LAYOUTS[4];
const BACKEND = 'packages/backend';
const codegenRoots = [`${BACKEND}/convex`, `${BACKEND}/confect/_generated`];
const INVENTORY_READER = `${BACKEND}/scripts/backend-inventory.ts`;
const env = { ...process.env, HUSKY: '0' };

const FROZEN_INSTALL = ['install', '--frozen-lockfile'];
const INFRA_INSTALL = ['install', '--frozen-lockfile', '--cwd', 'infra'];

export const CREATED_PROJECT_INSTALLS = {
	2: [FROZEN_INSTALL, INFRA_INSTALL],
	3: [['install'], FROZEN_INSTALL, INFRA_INSTALL],
	4: [['install'], FROZEN_INSTALL, INFRA_INSTALL]
} as const satisfies Record<TemplateSetupVersion, ReadonlyArray<readonly string[]>>;

export const CREATED_PROJECT = {
	slug: 'created-project',
	repo: 'example-owner/created-project',
	brand: 'Created Project',
	operator: 'Erika Mustermann',
	docs: 'off'
} as const;

export const CREATED_PROJECT_SETUP = [
	'run',
	'setup',
	`--slug=${CREATED_PROJECT.slug}`,
	`--repo=${CREATED_PROJECT.repo}`,
	`--brand=${CREATED_PROJECT.brand}`,
	`--operator=${CREATED_PROJECT.operator}`,
	'--without-docs'
];

const SETUP_VALUE_TESTS = [
	'src/lib/content',
	'docs',
	'marketing',
	'meta-titles',
	'pwa-manifest',
	'SEOHead'
];

function fail(message: string): never {
	throw new Error(message);
}

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
		cwd,
		encoding: 'utf8',
		env,
		maxBuffer: 256 * 1024 * 1024
	});
	if (result.status !== 0)
		fail(`git ${args.join(' ')} exited with ${result.status}:\n${result.stderr}`);
	return result.stdout;
}

function step(cwd: string, label: string, ...command: [string, ...string[]]): void {
	console.log(`\n== ${label}: ${command.join(' ')}`);
	const started = performance.now();
	const result = spawnSync(command[0], command.slice(1), {
		cwd,
		env,
		stdio: ['ignore', 'inherit', 'inherit']
	});
	const seconds = ((performance.now() - started) / 1000).toFixed(0);
	if (result.status !== 0)
		fail(`${label} exited with ${result.status ?? result.signal} after ${seconds} s`);
	console.log(`== ${label} passed in ${seconds} s`);
}

/** Runs every check, also after a failed one, so that one run names all failures. */
function independently(...checks: ReadonlyArray<() => void>): void {
	const failures = checks.flatMap((check) => {
		try {
			check();
			return [];
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error(`== ${message}`);
			return [message];
		}
	});
	if (failures.length > 0) fail(failures.join('\n'));
}

function records(output: string): string[] {
	return output.split('\0').filter(Boolean);
}

function commit(copy: string, message: string): string {
	git(copy, 'add', '--all');
	git(
		copy,
		'-c',
		'user.name=export',
		'-c',
		'user.email=export@localhost',
		'-c',
		'commit.gpgsign=false',
		'commit',
		'--quiet',
		'--no-verify',
		'--allow-empty',
		'--message',
		message
	);
	return git(copy, 'rev-parse', 'HEAD').trim();
}

function copyTree(root: string, copy: string, tracked: readonly string[]): string {
	for (const path of tracked) {
		mkdirSync(dirname(join(copy, path)), { recursive: true });
		cpSync(join(root, path), join(copy, path), { verbatimSymlinks: true });
	}
	git(copy, 'init', '--quiet');
	return commit(copy, 'full');
}

function backendInventory(reader: string, checkout: string): Inventory {
	const result = spawnSync('bun', [reader, join(checkout, BACKEND)], {
		cwd: join(checkout, BACKEND),
		encoding: 'utf8',
		env,
		maxBuffer: 64 * 1024 * 1024
	});
	if (result.status !== 0)
		fail(`The backend inventory of ${checkout} exited with ${result.status}:\n${result.stderr}`);
	return JSON.parse(result.stdout);
}

function contractViolations(
	copy: string,
	full: string,
	omitted: readonly string[],
	contractFiles: ReadonlySet<string>
): string[] {
	git(copy, 'add', '--all');
	const pending = new Set(omitted);
	const fields = records(git(copy, 'diff', '--cached', '--no-renames', '--raw', '-z', full));
	const violations: string[] = [];
	for (let index = 0; index < fields.length; index += 2) {
		const [fullMode, copyMode, , , status] = fields[index]!.slice(1).split(' ');
		const path = fields[index + 1]!;
		if (status === 'D' && pending.delete(path)) continue;
		if (status === 'M' && contractFiles.has(path) && fullMode === copyMode) continue;
		violations.push(`${status} ${fullMode} ${copyMode}\t${path}`);
	}
	return [...violations, ...[...pending].map((path) => `kept\t${path}`)];
}

function checkReducedExport(root: string, copy: string, tracked: readonly string[]): void {
	const workspaces = (['', ...tree.workspaces] as const satisfies readonly WorkspaceRoot[]).filter(
		(root) => tracked.includes(`${root}package.json`)
	);
	const contractFiles = new Set([...workspaces.map((root) => `${root}package.json`), 'bun.lock']);
	const omitted = tracked.filter((path) => inPathSets(tree, path, sets));
	const reader = join(root, INVENTORY_READER);
	const expected = backendInventory(reader, root);
	const full = copyTree(root, copy, tracked);
	const deleted = deletePathSets(copy, tracked, sets, tree);
	for (const workspace of workspaces) {
		const manifest = join(copy, `${workspace}package.json`);
		writeFileSync(manifest, reduceManifest(readFileSync(manifest, 'utf8'), sets, workspace));
	}
	console.log(`Exported ${copy} without ${sets.join(', ')}: ${deleted.length} paths deleted.`);
	const present = (path: string) => existsSync(join(copy, path));
	const unreachable = profileViolations(copy, present);
	if (unreachable.length > 0)
		fail(
			`The deploy workflow of the export runs steps on removed paths:\n${unreachable.join('\n')}`
		);
	const jobs = profileJobs(copy, present);
	console.log(
		jobs.length > 0
			? `== The deploy workflow of the export runs ${jobs.join(', ')}`
			: '== The export has no deploy workflow'
	);

	step(copy, 'Reconcile bun.lock', 'bun', 'install');
	step(copy, 'Frozen install', 'bun', 'install', '--frozen-lockfile');
	step(copy, 'Deploy stack install', 'bun', ...INFRA_INSTALL);
	commit(copy, 'export');
	step(copy, 'Confect codegen', 'bun', 'run', '--filter', '@repo/backend', 'confect:codegen');
	const inventory = inventoryViolations(expected, backendInventory(reader, copy));
	if (inventory.length > 0) {
		fail(
			`The backend inventory of the export differs from the full inventory minus ${sets.join(', ')}:\n${inventory.join('\n')}`
		);
	}
	console.log('== Backend inventory matches the full inventory minus the removed sets');
	const codegen = git(
		copy,
		'status',
		'--porcelain=v1',
		'--untracked-files=all',
		'--',
		...codegenRoots
	);
	if (codegen) fail(`Confect codegen changed its committed output:\n${codegen}`);
	independently(
		() => step(copy, 'Lint scope', 'bun', 'scripts/static-checks.ts', '--ci', '--scope', 'lint'),
		() => step(copy, 'Knip scope', 'bun', 'scripts/static-checks.ts', '--ci', '--scope', 'knip'),
		() => step(copy, 'Types scope', 'bun', 'scripts/static-checks.ts', '--ci', '--scope', 'types'),
		() => step(copy, 'Build', 'bun', 'run', '--filter', '@repo/web', 'build')
	);

	const violations = contractViolations(copy, full, omitted, contractFiles);
	if (violations.length > 0) {
		fail(`The export differs from the full tree outside its contract:\n${violations.join('\n')}`);
	}
	console.log(
		`\nThe export passed. It differs by ${omitted.length} deleted paths and its contract files.`
	);
}

function checkCreatedProject(root: string, copy: string, tracked: readonly string[]): void {
	copyTree(root, copy, tracked);
	const manifest: { templateSetupVersion: TemplateSetupVersion } = JSON.parse(
		readFileSync(join(copy, 'package.json'), 'utf8')
	);
	setupLayoutOf(manifest);
	const pinned = tracked.filter(
		(path) =>
			path.startsWith('apps/web/e2e/') &&
			[LEGAL_CONFIG.brandName, LEGAL_CONFIG.operatorName].some((name) =>
				readFileSync(join(copy, path), 'utf8').includes(name)
			)
	);
	if (pinned.length > 0) {
		fail(
			`These E2E files name the template brand or operator, which setup replaces. Read the name from LEGAL_CONFIG:\n${pinned.join('\n')}`
		);
	}
	console.log(`Copied ${copy} at setup version ${manifest.templateSetupVersion}.`);

	step(copy, 'Setup', 'bun', ...CREATED_PROJECT_SETUP);
	commit(copy, 'setup');
	for (const [index, args] of CREATED_PROJECT_INSTALLS[manifest.templateSetupVersion].entries()) {
		step(copy, `Install ${index + 1}`, 'bun', ...args);
	}
	independently(
		() =>
			step(
				copy,
				'Tooling tests',
				'bunx',
				'--no-install',
				'vitest',
				'run',
				'--config',
				'vitest.tooling.config.ts',
				'--maxWorkers=4',
				'--passWithNoTests=false'
			),
		() =>
			step(
				copy,
				'Web tests of the setup values',
				'bun',
				'run',
				'--cwd',
				'apps/web',
				'test:files',
				'--maxWorkers=4',
				'--passWithNoTests=false',
				...SETUP_VALUE_TESTS
			),
		() => step(copy, 'Deploy stack tests', 'bun', 'run', '--cwd', 'infra', 'test')
	);
	console.log('\nThe created project passed its checks.');
}

function inCopy(
	prefix: string,
	check: (root: string, copy: string, tracked: readonly string[]) => void
): void {
	const root = git(process.cwd(), 'rev-parse', '--show-toplevel').trim();
	const copy = mkdtempSync(join(tmpdir(), prefix));
	const started = performance.now();
	try {
		check(root, copy, trackedFiles(root));
	} catch (error) {
		console.error(`\n${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	} finally {
		console.log(`Duration: ${((performance.now() - started) / 1000).toFixed(0)} s`);
		rmSync(copy, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	if (process.argv.includes('--created-project')) inCopy('created-project-', checkCreatedProject);
	else inCopy('reduced-export-', checkReducedExport);
}
