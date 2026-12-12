import { spawn, type ChildProcess } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import {
	openWindowsJobLifetime,
	windowsJobCommand,
	type ChildCommand
} from '@repo/tooling/src/windows-job.ts';
import type { TemplateSetupVersion } from './archive.js';
import { DOCS_FLAGS, TESTS, type SetName } from './options.js';
import type { ResolvedOptions } from './prompts.js';

const MINIMUM_BUN_VERSION = [1, 4, 0] as const;
const BUN_REQUIREMENT = `Bun ${MINIMUM_BUN_VERSION.join('.')} or newer is required for setup and installation. Run "bun upgrade" or install it from https://bun.com/docs/installation.`;
const TERMINATION_GRACE_MS = 2_000;
const ENVIRONMENT_ALLOWLIST = new Set([
	'PATH',
	'HOME',
	'USERPROFILE',
	'HOMEDRIVE',
	'HOMEPATH',
	'TEMP',
	'TMP',
	'TMPDIR',
	'LANG',
	'LC_ALL',
	'LC_CTYPE',
	'SYSTEMROOT',
	'WINDIR',
	'COMSPEC',
	'PATHEXT',
	'TERM',
	'COLORTERM',
	'FORCE_COLOR',
	'NO_COLOR'
]);

export interface ProcessResult {
	code: number;
	stdout: string;
	stderr: string;
}

export interface RunProcessOptions {
	cwd?: string;
	env: NodeJS.ProcessEnv;
	signal: AbortSignal;
	capture?: boolean;
	platform?: NodeJS.Platform;
	hostEnvironment?: NodeJS.ProcessEnv;
}

function executableNames(platform: NodeJS.Platform): string[] {
	return platform === 'win32' ? ['bun.exe'] : ['bun'];
}

function pathContract(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
	return platform === 'win32' ? path.win32 : path.posix;
}

export async function resolveBunExecutable(
	environment: NodeJS.ProcessEnv = process.env,
	cwd: string = process.cwd(),
	platform: NodeJS.Platform = process.platform,
	currentBun: string | null = process.versions.bun ? process.execPath : null
): Promise<string> {
	if (currentBun) return currentBun;
	const searchPath = environment.PATH ?? environment.Path ?? environment.path;
	if (searchPath === undefined) throw new Error('Bun was not found because PATH is unavailable.');
	const paths = pathContract(platform);
	for (const directory of searchPath.split(paths.delimiter)) {
		const absoluteDirectory = paths.resolve(cwd, directory || '.');
		for (const name of executableNames(platform)) {
			const candidate = paths.join(absoluteDirectory, name);
			try {
				await access(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
				return candidate;
			} catch {
				// Best effort while probing or terminating a process.
			}
		}
	}
	throw new Error(BUN_REQUIREMENT);
}

export function filteredEnvironment(
	environment: NodeJS.ProcessEnv = process.env,
	cwd: string = process.cwd(),
	platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = {};
	const paths = pathContract(platform);
	for (const [name, value] of Object.entries(environment)) {
		if (value === undefined || !ENVIRONMENT_ALLOWLIST.has(name.toUpperCase())) continue;
		result[name] =
			name.toUpperCase() === 'PATH'
				? value
						.split(paths.delimiter)
						.map((directory) => paths.resolve(cwd, directory || '.'))
						.join(paths.delimiter)
				: value;
	}
	result.HUSKY = '0';
	return result;
}

function processGroupExists(pid: number): boolean {
	try {
		process.kill(-pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function terminatePosixGroup(pid: number): Promise<void> {
	if (!processGroupExists(pid)) return;
	try {
		process.kill(-pid, 'SIGTERM');
	} catch {
		// Best effort while probing or terminating a process.
	}
	await new Promise((resolve) => setTimeout(resolve, TERMINATION_GRACE_MS));
	if (!processGroupExists(pid)) return;
	try {
		process.kill(-pid, 'SIGKILL');
	} catch {
		// Best effort while probing or terminating a process.
	}
}

export function spawnEnvironment(
	environment: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
	hostEnvironment: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
	return platform === 'win32' ? { ...hostEnvironment, ...environment } : environment;
}

function collect(stream: NodeJS.ReadableStream | null): { value: () => string } {
	let output = '';
	stream?.on('data', (chunk) => (output += String(chunk)));
	return { value: () => output };
}

export async function waitForChild(
	child: ChildProcess
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
	return await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.once('close', (code, signal) => resolve({ code, signal }));
	});
}

export async function runProcess(
	command: ChildCommand,
	options: RunProcessOptions
): Promise<ProcessResult> {
	const platform = options.platform ?? process.platform;
	const lifetime = await openWindowsJobLifetime({ platform });
	const wrapped = windowsJobCommand(
		{ ...command, env: options.env },
		{
			platform,
			...(lifetime ? { lifetime, inheritEnvironment: false } : {})
		}
	);
	let child: ChildProcess | undefined;
	let forceTimer: ReturnType<typeof setTimeout> | undefined;
	let aborted = options.signal.aborted;
	const onAbort = () => {
		aborted = true;
		if (!child?.pid) return;
		const pid = child.pid;
		if (platform === 'win32') child.kill();
		else {
			try {
				process.kill(-pid, 'SIGTERM');
			} catch {
				// Best effort while probing or terminating a process.
			}
		}
		forceTimer = setTimeout(() => {
			if (platform === 'win32') child?.kill('SIGKILL');
			else {
				try {
					process.kill(-pid, 'SIGKILL');
				} catch {
					// Absence is handled by the surrounding control flow.
				}
			}
		}, TERMINATION_GRACE_MS);
	};
	options.signal.addEventListener('abort', onAbort, { once: true });
	try {
		if (aborted) return { code: 130, stdout: '', stderr: '' };
		child = spawn(wrapped.command, wrapped.args, {
			cwd: options.cwd,
			env: spawnEnvironment(wrapped.env ?? {}, platform, options.hostEnvironment),
			detached: platform !== 'win32',
			stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
			windowsHide: true
		});
		const stdout = collect(options.capture ? child.stdout : null);
		const stderr = collect(options.capture ? child.stderr : null);
		const result = await waitForChild(child);
		if (platform !== 'win32' && child.pid) await terminatePosixGroup(child.pid);
		if (aborted) return { code: 130, stdout: stdout.value(), stderr: stderr.value() };
		if (result.code !== null)
			return { code: result.code, stdout: stdout.value(), stderr: stderr.value() };
		const signalNumbers: Partial<Record<NodeJS.Signals, number>> = {
			SIGHUP: 1,
			SIGINT: 2,
			SIGQUIT: 3,
			SIGTERM: 15
		};
		const signalCode = result.signal ? 128 + (signalNumbers[result.signal] ?? 1) : 1;
		return { code: signalCode, stdout: stdout.value(), stderr: stderr.value() };
	} finally {
		if (forceTimer) clearTimeout(forceTimer);
		options.signal.removeEventListener('abort', onAbort);
		await lifetime?.close();
	}
}

export function assertSupportedBunVersion(value: string): void {
	const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
	if (!match) throw new Error('Bun returned an unrecognized version.');
	const version = match.slice(1).map(Number);
	for (let index = 0; index < MINIMUM_BUN_VERSION.length; index++) {
		if (version[index]! > MINIMUM_BUN_VERSION[index]!) return;
		if (version[index]! < MINIMUM_BUN_VERSION[index]!) {
			throw new Error(BUN_REQUIREMENT);
		}
	}
}

export async function verifyBun(
	signal: AbortSignal,
	environment: NodeJS.ProcessEnv = process.env,
	cwd: string = process.cwd()
): Promise<{ executable: string; environment: NodeJS.ProcessEnv }> {
	const executable = await resolveBunExecutable(environment, cwd);
	const filtered = filteredEnvironment(environment, cwd);
	const result = await runProcess(
		{ command: executable, args: ['--version'], env: filtered },
		{ env: filtered, signal, capture: true }
	);
	if (result.code === 130) throw new Error('Scaffolding aborted.');
	if (result.code !== 0) throw new Error('Bun could not report its version.');
	assertSupportedBunVersion(result.stdout);
	return { executable, environment: filtered };
}

type InstallSteps = [string[], ...string[][]];

/** The sets a project leaves out, with the list of the files the creator extracted. */
export interface Omission {
	readonly sets: readonly SetName[];
	readonly archiveList: string;
}

interface SetupProtocol {
	/** The flags that ask setup to leave out the sets of `omission`. */
	readonly without: (omission: Omission) => string[];
	readonly installs: (omitting: boolean) => InstallSteps;
}

const FROZEN_INSTALL = ['install', '--frozen-lockfile'];

/** Every setup version reads `--without-tests`; a set other than `tests` needs `--without <set>`. */
const withoutFlags = ({ sets, archiveList }: Omission) => [
	...sets.map((set) => (set === TESTS ? '--without-tests' : `--without=${set}`)),
	`--archive-files=${archiveList}`
];

/**
 * The words each setup version understands. A version 3 setup removes the creator workspace that
 * `bun.lock` lists, so its project reconciles the lockfile before the frozen check in both profiles.
 */
const SETUP_PROTOCOLS = {
	2: {
		without: withoutFlags,
		installs: (omitting) => (omitting ? [['install'], FROZEN_INSTALL] : [FROZEN_INSTALL])
	},
	3: {
		without: withoutFlags,
		installs: () => [['install'], FROZEN_INSTALL]
	}
} as const satisfies Record<TemplateSetupVersion, SetupProtocol>;

/** `omission` asks setup to leave out its sets. */
export function setupArguments(
	options: ResolvedOptions,
	version: TemplateSetupVersion,
	omission?: Omission
): string[] {
	const args = ['run', 'setup'];
	for (const [flag, value] of [
		['--slug', options.slug],
		['--repo', options.repo],
		['--brand', options.brand],
		['--company', options.company],
		['--operator', options.operator],
		['--street', options.street],
		['--postal-code', options.postalCode],
		['--city', options.city],
		['--country', options.country],
		['--email', options.email]
	] as const) {
		if (value !== undefined) args.push(`${flag}=${value}`);
	}
	if (options.docs !== undefined) args.push(`--${DOCS_FLAGS[options.docs]}`);
	if (omission !== undefined) args.push(...SETUP_PROTOCOLS[version].without(omission));
	return args;
}

const INFRA_INSTALL = ['install', '--frozen-lockfile', '--cwd', 'infra'];

export const hasInfraPackage = (target: string): boolean =>
	existsSync(path.join(target, 'infra', 'package.json'));

/** The Bun arguments that install a project, in order; a rewritten bun.lock comes before its check. */
export function installSteps(
	version: TemplateSetupVersion,
	omitting: boolean,
	withInfra = false
): InstallSteps {
	const [first, ...rest] = SETUP_PROTOCOLS[version].installs(omitting);
	return withInfra ? [first, ...rest, INFRA_INSTALL] : [first, ...rest];
}

export async function runSetupAndInstall(input: {
	bun: string;
	environment: NodeJS.ProcessEnv;
	target: string;
	options: ResolvedOptions;
	version: TemplateSetupVersion;
	omission?: Omission;
	signal: AbortSignal;
	onSetupComplete: () => Promise<void>;
	run?: typeof runProcess;
}): Promise<'ready' | 'needs-install'> {
	const run = input.run ?? runProcess;
	const setup = await run(
		{
			command: input.bun,
			args: setupArguments(input.options, input.version, input.omission),
			env: input.environment
		},
		{ cwd: input.target, env: input.environment, signal: input.signal }
	);
	if (setup.code === 130) throw new Error('Scaffolding aborted.');
	if (setup.code !== 0) throw new Error(`Template setup failed with exit code ${setup.code}.`);
	await input.onSetupComplete();
	if (input.options.skipInstall) return 'needs-install';
	for (const args of installSteps(
		input.version,
		input.omission !== undefined,
		hasInfraPackage(input.target)
	)) {
		const install = await run(
			{ command: input.bun, args, env: input.environment },
			{ cwd: input.target, env: input.environment, signal: input.signal }
		);
		if (install.code === 130) throw new Error('Scaffolding aborted.');
		if (install.code !== 0)
			throw new Error(`Dependency installation failed with exit code ${install.code}.`);
	}
	return 'ready';
}
