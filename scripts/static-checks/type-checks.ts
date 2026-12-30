import { existsSync, readFileSync, realpathSync } from 'fs';
import path from 'path';
import type { Diagnostic } from 'typescript';
import type { Owner, StarterWorkspace } from '../../.agents/skills/upstream-sync/layout/v3';
import {
	CHECKOUT_LAYOUT,
	locateOwner,
	type CheckLayout,
	type TypeCheck,
	type TypeProject
} from './layout';
import { formatPathForDiagnostic, isMissingPathError, REPO_ROOT, toPosix } from './paths';
import { runCommand } from './process';
import { fail, note, runEveryPart } from './report';
import { routesOf, TYPE_CHECKS } from './routes';
import { commandLine, runStep, type CheckRun } from './run';

const DEPENDENCY_SECTIONS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies'
] as const;

type PackageManifest = { readonly name?: string } & {
	readonly [S in (typeof DEPENDENCY_SECTIONS)[number]]?: Readonly<Record<string, string>>;
};

/**
 * The owners whose package.json names a package of `changed`, directly or through another
 * package. The root is no package, and its manifest names only the tools it installs.
 */
function dependentOwners<O extends Owner>(
	layout: CheckLayout<O>,
	changed: ReadonlyArray<StarterWorkspace | O>
): Set<StarterWorkspace | O> {
	const manifests = new Map<StarterWorkspace | O, PackageManifest>();
	for (const owner of Object.keys(layout.owners) as Array<StarterWorkspace | O>) {
		const { directory } = layout.owners[owner];
		const manifest = path.join(REPO_ROOT, directory, 'package.json');
		if (directory === '' || !existsSync(manifest)) continue;
		manifests.set(owner, JSON.parse(readFileSync(manifest, 'utf8')));
	}
	const dependents = new Set<StarterWorkspace | O>();
	const reached = new Set(changed);
	for (const owner of reached) {
		const name = manifests.get(owner)?.name;
		if (name === undefined) continue;
		for (const [dependent, manifest] of manifests) {
			if (!DEPENDENCY_SECTIONS.some((section) => manifest[section]?.[name])) continue;
			dependents.add(dependent);
			reached.add(dependent);
		}
	}
	return dependents;
}

/**
 * The projects `check` runs over `files`, the changed files that any type check reads: those of
 * the owners whose files it routes, then those of every package that depends on a changed one.
 * Without `files`, every project of the check.
 */
export function typeRuns<O extends Owner>(
	layout: CheckLayout<O>,
	check: TypeCheck,
	files?: readonly string[]
): Array<TypeProject<O>> {
	const projects: { readonly [K in StarterWorkspace | O]?: TypeProject<O> } =
		layout.typeProjects[check];
	const ownersOf = (names: readonly string[]) => names.map((file) => locateOwner(layout, file)[0]);
	const selected =
		files === undefined
			? Object.values<TypeProject<O> | undefined>(projects)
			: [
					...ownersOf(files.filter(routesOf(layout).routes[check])),
					...dependentOwners(layout, ownersOf(files))
				].map((owner) => projects[owner]);
	const runs = new Map<string, TypeProject<O>>();
	for (const project of selected) {
		if (project) runs.set(`${project.runsIn}\0${project.args.join('\0')}`, project);
	}
	return [...runs.values()];
}

/** The type project configs, repository-relative, in the order the type checks run. */
export function typeProjectConfigs<O extends Owner>(layout: CheckLayout<O>): string[] {
	return [
		...new Set(
			TYPE_CHECKS.flatMap((check) =>
				typeRuns(layout, check).map(
					(project) => layout.owners[project.runsIn].directory + project.config
				)
			)
		)
	];
}

/**
 * A project beside its own bun.lock, such as the deploy stack, is outside the root install.
 * Without its packages, TypeScript reports every import of them instead of the cause.
 */
function assertTypeProjectInstalled<O extends Owner>(
	{ owners }: CheckLayout<O>,
	project: TypeProject<O>
) {
	const directory = path.posix.dirname(owners[project.runsIn].directory + project.config);
	const installs = (entry: string) => existsSync(path.join(REPO_ROOT, directory, entry));
	if (!installs('bun.lock') || installs('node_modules')) return;
	fail(
		`${directory}/ has its own bun.lock, but its packages are not installed.`,
		`  Run \`bun install --frozen-lockfile --cwd ${directory}\`, then retry.`
	);
}

/** Refuses the run before its first command when a type project it will check lacks its packages. */
export function assertTypeProjectsInstalled<O extends Owner>({
	layout,
	ledger,
	scopedMode
}: CheckRun<O>): void {
	const files = scopedMode ? ledger.typeFiles() : undefined;
	for (const check of TYPE_CHECKS) {
		for (const project of typeRuns(layout, check, files))
			assertTypeProjectInstalled(layout, project);
	}
}

/**
 * The named source files that no type-checked project reads, answered by TypeScript.
 *
 * The type routes pick a check by extension or prefix, and the check then reads only what
 * its tsconfig includes plus whatever those files import. A standalone root `probe.ts`
 * reaches svelte-check by extension, the generated SvelteKit project never includes it,
 * and without this the ledger would report a whole-project type check over a file it never
 * read (#929).
 *
 * Membership is the program, not the include list: svelte-check reports errors in
 * `scripts/dev-ports.ts` because `vite.config.ts` imports it, so a root-only answer would
 * reject a file the check does cover. The include lists are consulted first because they
 * are cheap, and a program is built only while some named file is still unaccounted for.
 * Svelte components count as project files the way svelte-check parses the config, but
 * their imports are not followed, so a module reachable only from a component is rejected.
 *
 * The program reads every file under `node_modules` as empty, because only repository files
 * decide the answer and parsing every resolved declaration dominates its time and memory. A
 * repository file reachable only through a `node_modules` declaration is therefore rejected.
 *
 * Both sides are compared as canonical paths. resolveInputs() names a symbolic link by its
 * target, while TypeScript lists a link under its own name, so an included link would
 * otherwise reject the very file it points to.
 *
 * `configs` are the TypeScript project configs the type checks read. A missing config is
 * skipped, because the check that owns it already fails or is skipped on its own.
 */
export async function filesOutsideTypeProjects(
	files: string[],
	configs = typeProjectConfigs(CHECKOUT_LAYOUT),
	cwd = REPO_ROOT
): Promise<string[]> {
	if (files.length === 0) return [];
	const { default: ts } = await import('typescript');
	const relative = (file: string): string => {
		let canonical = path.resolve(cwd, file);
		try {
			canonical = realpathSync(canonical);
		} catch (error) {
			if (!isMissingPathError(error)) throw error;
		}
		return toPosix(path.relative(cwd, canonical));
	};
	const message = (diagnostic: Diagnostic): string =>
		ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
	const projects = configs
		.filter((config) => existsSync(path.join(cwd, config)))
		.map((config) => {
			const parsed = ts.getParsedCommandLineOfConfigFile(
				path.join(cwd, config),
				undefined,
				{
					...ts.sys,
					onUnRecoverableConfigFileDiagnostic: (diagnostic) =>
						fail(`Cannot read TypeScript project ${config}: ${message(diagnostic)}`)
				},
				undefined,
				undefined,
				[{ extension: 'svelte', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }]
			);
			const [error] = parsed?.errors ?? [];
			if (!parsed || error) {
				fail(
					`Cannot read TypeScript project ${config}${error ? `: ${message(error)}` : '.'}`,
					'  Type coverage of the named files is decided by this project, so the run stops.'
				);
			}
			return parsed;
		});

	const roots = new Set(projects.flatMap((project) => project.fileNames.map(relative)));
	let remaining = files.filter((file) => !roots.has(file));
	for (const project of projects) {
		if (remaining.length === 0) break;
		const host = ts.createCompilerHost(project.options);
		const getSourceFile = host.getSourceFile.bind(host);
		host.getSourceFile = (fileName, languageVersion, ...rest) =>
			toPosix(path.relative(cwd, fileName)).split('/').includes('node_modules')
				? ts.createSourceFile(fileName, '', languageVersion)
				: getSourceFile(fileName, languageVersion, ...rest);
		const program = ts.createProgram({
			rootNames: project.fileNames,
			options: project.options,
			projectReferences: project.projectReferences,
			host
		});
		const read = new Set(program.getSourceFiles().map((source) => relative(source.fileName)));
		remaining = remaining.filter((file) => !read.has(file));
	}
	return remaining;
}

/**
 * Runs the projects of one type check that this run has not run yet, over the whole project
 * or over the changed files of a scoped run, and answers whether the check has a project.
 */
function typeCheckRunner<O extends Owner>(run: CheckRun<O>) {
	const ranTypeProjects = new Set<string>();
	const files = run.scopedMode ? run.ledger.typeFiles() : undefined;
	return async (check: TypeCheck, env?: NodeJS.ProcessEnv): Promise<boolean> => {
		const projects = typeRuns(run.layout, check, files);
		await runEveryPart(projects, async (project) => {
			const key = `${project.runsIn}\0${project.args.join('\0')}`;
			if (ranTypeProjects.has(key)) return;
			ranTypeProjects.add(key);
			const [bun, args, { cwd }] = commandLine(run.layout, project);
			await runCommand(bun, args, env ? { cwd, env } : { cwd });
		});
		return projects.length > 0;
	};
}

/**
 * A types-only run over named files asked whether those files type-check, so a file no
 * project reads fails it before any check starts. Only this run can fail on the answer,
 * so only this run pays for it: building the programs costs seconds and gigabytes that
 * a pre-push run including lint, which has already linted the file, would spend on a
 * note. The pre-commit hook is `--staged --scope lint` and never reaches this.
 */
async function checkTypeCoverage<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const sources = run.ledger.typeSources();
	const configs = typeProjectConfigs(run.layout);
	const untyped = await filesOutsideTypeProjects(sources, configs);
	if (untyped.length > 0) {
		fail(
			`${untyped.length} named source file(s) are read by no type-checked TypeScript project: ` +
				untyped.map(formatPathForDiagnostic).join(', '),
			'  Type checks read only what their tsconfig includes and what those files import, so\n' +
				'  a green types run would not cover these. Include or import each file in one of\n' +
				`  ${configs.join(', ')},\n` +
				'  or leave it out of --scope types; a run that includes lint still checks it.\n' +
				'  A module that only a Svelte component imports is checked by svelte-check but not\n' +
				'  recognized here; verify it with the whole-project `bun scripts/static-checks.ts --scope types`.'
		);
	}
	note(`${sources.length} named source file(s) are read by a type-checked project`);
}

/** The type checks after svelte-check and create-saas-starter, in the order they run. */
const PROJECT_TYPE_STEPS = [
	{
		check: 'skill-types',
		title: 'Agent skill type checking',
		none: 'No agent skill TypeScript files to check'
	},
	{
		check: 'script-types',
		title: 'Script type checking',
		none: 'No script TypeScript files to check'
	},
	{
		check: 'infra-types',
		title: 'Deploy stack type checking',
		none: 'No deploy stack TypeScript files to check'
	},
	{ check: 'convex', title: 'Convex type checking', none: 'No Convex files to check' }
] as const satisfies ReadonlyArray<{ check: TypeCheck; title: string; none: string }>;

/** Types group: build-emails, svelte-check and dedicated TypeScript projects. */
export async function runTypeChecks<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const { layout, ledger, scopedMode } = run;
	const runTypeCheck = typeCheckRunner(run);
	if (scopedMode && run.scope === 'types') {
		await runStep(run, 'Type project coverage', () => checkTypeCoverage(run));
	}

	// Type checking needs the built emails
	await runStep(run, 'Build emails', async () => {
		await runCommand(...commandLine(layout, layout.tasks['build-emails']));
		ledger.ran('build-emails');
	});

	await runStep(run, 'Type checking', async () => {
		// TypeScript 7 (`@typescript/native`) checks the svelte2tsx output about twice as
		// fast. `typescript` stays 6 for tools that need its JS API (#726). Plain `--tsgo`
		// reports a missing shadow file for `files` entries in tsconfig.json, so it stays off.
		const ran = await runTypeCheck('svelte-check', {
			...process.env,
			NODE_OPTIONS: '--max-old-space-size=8192'
		});
		if (!ran) {
			note('No TypeScript/Svelte files to check');
			ledger.ran('svelte-check', 0);
		} else {
			// svelte-check is tsconfig-driven: the changed files decide whether it runs, then it
			// type-checks the whole project.
			ledger.ran('svelte-check', 'project');
		}
	});

	// create-saas-starter has a separate NodeNext project and also owns the shared
	// Windows process helper. App svelte-check deliberately excludes the package.
	await runStep(run, 'create-saas-starter type checking', async () => {
		if (run.creatorState === 'absent') {
			note('Generated project has no creator package');
			ledger.skipped('cli-types', 'creator package removed by setup');
		} else if (await runTypeCheck('cli-types')) {
			ledger.ran('cli-types', 'project');
		} else {
			note('No create-saas-starter TypeScript inputs to check');
			ledger.ran('cli-types', 0);
		}
	});

	for (const { check, title, none } of PROJECT_TYPE_STEPS) {
		await runStep(run, title, async () => {
			if (await runTypeCheck(check)) {
				ledger.ran(check, 'project');
			} else {
				note(none);
				ledger.ran(check, 0);
			}
		});
	}

	// Validate through the public constructor without credentials or remote operations.
	await runStep(run, 'Autumn config', async () => {
		await runCommand(...commandLine(layout, layout.tasks['Autumn config']));
		ledger.ran('Autumn config');
	});
}
