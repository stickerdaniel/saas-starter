#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTemplateArchive, type ValidatedArchive } from './archive.js';
import {
	CLI_VERSION,
	HELP_TEXT,
	parseCliOptions,
	TESTS,
	UsageError,
	validateProvidedValues,
	type SetName
} from './options.js';
import {
	chooseDocs,
	confirmTemplateTrust,
	isNonInteractive,
	PromptCancelledError,
	resolveOptions,
	type PromptAdapter
} from './prompts.js';
import {
	hasInfraPackage,
	installSteps,
	runSetupAndInstall,
	setupArguments,
	verifyBun,
	type Omission
} from './process.js';
import {
	createStagingTarget,
	initialMarker,
	inspectTarget,
	publishStagedTarget,
	StagingTargetError,
	throwIfAborted,
	updateMarker,
	validateArchiveTargetPaths,
	writeArchive,
	writeArchiveList,
	writeLinks,
	type ScaffoldMarker,
	type ScaffoldPhase
} from './target.js';
import { downloadTemplateArchive, resolveTemplateRef } from './template.js';

export interface CliIo {
	stdout: (message: string) => void;
	stderr: (message: string) => void;
	stdin: NodeJS.ReadStream;
	environment: NodeJS.ProcessEnv;
	cwd: string;
	prompts?: PromptAdapter;
	interrupts?: InterruptEmitter;
}

export interface CliRuntime {
	inspectTarget: typeof inspectTarget;
	createStagingTarget: typeof createStagingTarget;
	publishStagedTarget: typeof publishStagedTarget;
	runSetupAndInstall: typeof runSetupAndInstall;
	updateMarker: typeof updateMarker;
	writeLinks: typeof writeLinks;
}

const defaultIo: CliIo = {
	stdout: (message) => console.log(message),
	stderr: (message) => console.error(message),
	stdin: process.stdin,
	environment: process.env,
	cwd: process.cwd()
};

const defaultRuntime: CliRuntime = {
	inspectTarget,
	createStagingTarget,
	publishStagedTarget,
	runSetupAndInstall,
	updateMarker,
	writeLinks
};

export interface InterruptEmitter {
	on(event: 'SIGINT', listener: () => void): unknown;
	off(event: 'SIGINT', listener: () => void): unknown;
}

export function listenForInterrupt(
	listener: () => void,
	emitter: InterruptEmitter = process
): () => void {
	emitter.on('SIGINT', listener);
	return () => emitter.off('SIGINT', listener);
}

export const LINK_SKILLS_COMMAND = `node -e "for (const entry of fs.readdirSync('.agents/skills', { withFileTypes: true })) if (entry.isDirectory()) fs.symlinkSync('../../.agents/skills/' + entry.name, '.claude/skills/' + entry.name, 'dir')"`;

const minimumNodeVersion = [22, 22, 2] as const;

/** The generated project needs Node.js 22.22.2 or newer. */
export function assertSupportedNodeVersion(version = process.versions.node): void {
	const parts = version.split('.').map(Number);
	const difference = minimumNodeVersion
		.map((minimum, i) => (parts[i] ?? 0) - minimum)
		.find((part) => part !== 0);
	if ((difference ?? 0) < 0) {
		throw new Error(`Node.js ${minimumNodeVersion.join('.')} or newer is required.`);
	}
}

function legalReminder(options: Awaited<ReturnType<typeof resolveOptions>>): string | undefined {
	const { company, operator, street, postalCode, city, country, email } = options;
	if (company && operator && street && postalCode && city && country && email) return undefined;
	return 'Review the generated legal identity values before publishing or deploying the project.';
}

function quoted(value: string, platform: NodeJS.Platform = process.platform): string {
	if (platform === 'win32') return `'${value.replaceAll("'", "''")}'`;
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function navigation(target: string, platform: NodeJS.Platform = process.platform): string {
	return platform === 'win32'
		? `Set-Location -LiteralPath ${quoted(target, platform)}`
		: `cd ${quoted(target, platform)}`;
}

/** A command line for the user's shell: a plain argument stays bare, any other is quoted. */
function commandLine(command: string, args: string[]): string {
	return [command, ...args.map((arg) => (/^[\w./-][\w./=-]*$/.test(arg) ? arg : quoted(arg)))].join(
		' '
	);
}

export async function runCli(
	args: string[],
	io: CliIo = defaultIo,
	runtimeOverrides: Partial<CliRuntime> = {}
): Promise<number> {
	const runtime = { ...defaultRuntime, ...runtimeOverrides };
	const controller = new AbortController();
	let interrupted = false;
	const onSigint = () => {
		interrupted = true;
		controller.abort(new Error('Scaffolding interrupted.'));
	};
	const removeInterruptListener = listenForInterrupt(onSigint, io.interrupts);
	let recoveryPath: string | undefined;
	let recovery: string[] = [];
	let marker: ScaffoldMarker | undefined;
	let phase: ScaffoldPhase = 'files';
	try {
		const parsed = parseCliOptions(args);
		if (parsed.help) {
			io.stdout(HELP_TEXT);
			return 0;
		}
		if (parsed.version) {
			io.stdout(CLI_VERSION);
			return 0;
		}
		assertSupportedNodeVersion();
		validateProvidedValues(parsed);
		const interactive = !parsed.dryRun && !isNonInteractive(parsed, io.stdin, io.environment);
		const options = await resolveOptions(parsed, {
			interactive,
			prompts: io.prompts,
			signal: controller.signal
		});
		const target = await runtime.inspectTarget(options.directory, io.cwd);
		throwIfAborted(controller.signal);

		if (options.dryRun) {
			io.stdout(`Dry run complete. Target is available: ${target.path}`);
			const reminder = legalReminder(options);
			if (reminder) io.stdout(reminder);
			return 0;
		}
		if (!interactive && !options.trustTemplate) {
			throw new UsageError('Template execution requires explicit --trust-template.');
		}

		const bun = await verifyBun(controller.signal, io.environment, io.cwd);
		const resolved = await resolveTemplateRef(options.ref, controller.signal);
		const compressed = await downloadTemplateArchive(resolved.sha, controller.signal);
		throwIfAborted(controller.signal);
		const archive = await validateTemplateArchive(compressed, resolved.sha);
		throwIfAborted(controller.signal);
		const { version } = archive.tree;
		assertOmittable(options.without, archive, resolved.sha);
		validateArchiveTargetPaths(target.path, archive);
		const setupOptions = {
			...options,
			docs: await chooseDocs(
				resolved.sha,
				archive.setupFlags,
				options.docs,
				interactive,
				controller.signal,
				io.prompts
			)
		};
		throwIfAborted(controller.signal);
		await confirmTemplateTrust(
			resolved.sha,
			interactive,
			options.trustTemplate,
			controller.signal,
			io.prompts
		);
		throwIfAborted(controller.signal);

		marker = initialMarker({
			ref: resolved.ref,
			sha: resolved.sha,
			archiveSha256: archive.sha256
		});
		let staging: string;
		try {
			staging = await runtime.createStagingTarget(target, marker, controller.signal, {
				environment: io.environment
			});
		} catch (error) {
			if (error instanceof StagingTargetError) recoveryPath = error.recoveryPath;
			throw error;
		}
		recoveryPath = staging;
		validateArchiveTargetPaths(staging, archive);
		await writeArchive(staging, archive, controller.signal);
		const links = await runtime.writeLinks(staging, archive, controller.signal);
		const omission: Omission | undefined =
			options.without.length > 0
				? { sets: options.without, archiveList: await writeArchiveList(staging, archive) }
				: undefined;
		const omitting = omission !== undefined;
		phase = 'setup';
		marker = await runtime.updateMarker(staging, marker, 'incomplete', phase);
		recovery = [
			omitting
				? `To repeat setup without ${omittedNames(options.without)}, run these commands:`
				: 'To repeat setup, run these commands:',
			navigation(staging),
			commandLine('bun', setupArguments(setupOptions, version, omission))
		];

		const state = await runtime.runSetupAndInstall({
			bun: bun.executable,
			environment: bun.environment,
			target: staging,
			options: setupOptions,
			version,
			omission,
			signal: controller.signal,
			onSetupComplete: async () => {
				if (omission) {
					await rm(omission.archiveList, { force: true }).catch(() => {});
					await rmdir(path.dirname(omission.archiveList)).catch(() => {});
				}
				recovery = [
					omitting
						? `Setup left out ${omittedNames(options.without)}. To install the dependencies, run these commands:`
						: 'To install the dependencies, run these commands:',
					navigation(staging),
					...installSteps(version, omitting, hasInfraPackage(staging)).map((args) =>
						commandLine('bun', args)
					)
				];
				phase = 'install';
				marker = await runtime.updateMarker(staging, marker!, 'incomplete', phase);
			}
		});
		throwIfAborted(controller.signal);
		if (state === 'ready') recovery = [];
		const pendingInstall =
			state === 'needs-install'
				? installSteps(version, omitting, hasInfraPackage(staging))
				: undefined;
		phase = 'complete';
		marker = await runtime.updateMarker(staging, marker, state, phase);
		throwIfAborted(controller.signal);
		const publication = await runtime.publishStagedTarget(target, staging, controller.signal);
		recoveryPath = undefined;
		if (publication.retainedStaging) {
			io.stderr(
				`Warning: The project was created successfully, but staging files remain at ${publication.retainedStaging}.`
			);
		}

		io.stdout(`Created ${options.brand} at ${target.path}`);
		io.stdout(navigation(target.path));
		if (pendingInstall) {
			const [first, ...checks] = pendingInstall;
			io.stdout(
				'If others could have changed this project, do not run the commands below. Create a fresh copy from a trusted revision in a private directory.'
			);
			io.stdout(`Run bun ${first.join(' ')} before starting the app.`);
			for (const check of checks)
				io.stdout(`Then run bun ${check.join(' ')} to check the lockfile.`);
		}
		io.stdout('Run bun run dev and open the URL it prints.');
		io.stdout(
			'To use Git, run git init, then bun run prepare, then make the first commit. prepare turns on the commit hooks. They check the whole project in the first commit, which can take several minutes.'
		);
		io.stdout(
			'The generated README lists the seeded local test account. Use it only for local development.'
		);
		if (links === 'refused') {
			io.stderr(
				'Warning: The system refused symbolic links, so .claude/skills is empty and Claude Code finds no project skills. On Windows, turn on Developer Mode. Then run this command in the project:'
			);
			io.stderr(LINK_SKILLS_COMMAND);
		}
		const reminder = legalReminder(options);
		if (reminder) io.stdout(reminder);
		return 0;
	} catch (error) {
		if (recoveryPath && marker) {
			await runtime.updateMarker(recoveryPath, marker, 'incomplete', phase).catch(() => {});
		}
		if (interrupted || controller.signal.aborted) {
			io.stderr(
				recoveryPath
					? `Scaffolding interrupted. Recovery files were preserved at ${recoveryPath}.`
					: 'Scaffolding interrupted before recovery files were created.'
			);
			for (const line of recovery) io.stderr(line);
			return 130;
		}
		if (error instanceof PromptCancelledError) return 130;
		const message = error instanceof Error ? error.message : String(error);
		io.stderr(
			error instanceof UsageError
				? `Error: ${message}\nRun create-saas-starter --help for usage.`
				: `Error: ${message}`
		);
		if (recoveryPath) {
			io.stderr(
				`Recovery files were preserved at ${recoveryPath}. Resolve the reported phase and continue manually.`
			);
		}
		for (const line of recovery) io.stderr(line);
		return 1;
	} finally {
		removeInterruptListener();
	}
}

function omittedNames(sets: readonly SetName[]): string {
	const names = sets.map((set) => (set === TESTS ? 'the test suite' : set));
	return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function assertOmittable(sets: readonly SetName[], archive: ValidatedArchive, sha: string): void {
	for (const set of sets) {
		if (!archive.profiles.includes(set)) {
			throw new Error(
				`Template revision ${sha} cannot leave out ${omittedNames([set])}: its package.json has no ${JSON.stringify(set)} in templateProfiles.`
			);
		}
		if (set !== TESTS && archive.tree.version === 2) {
			throw new Error(
				`Template revision ${sha} cannot leave out ${set}: its templateSetupVersion 2 setup removes only the test suite.`
			);
		}
	}
}

function isMainModule(): boolean {
	if (!process.argv[1]) return false;
	try {
		return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}

if (isMainModule()) process.exitCode = await runCli(process.argv.slice(2));
