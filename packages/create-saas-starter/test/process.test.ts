import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
	chmod,
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	symlink,
	writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	assertSupportedBunVersion,
	filteredEnvironment,
	resolveBunExecutable,
	runProcess,
	runSetupAndInstall,
	setupArguments,
	spawnEnvironment,
	waitForChild
} from '../src/process.js';
import { TESTS, type SetName } from '../src/options.js';
import type { ResolvedOptions } from '../src/prompts.js';
import { childWork, removeDirectories, settleChildWork } from './child-work.js';

const temporaryDirectories: string[] = [];
afterEach(async () => {
	await settleChildWork();
	await removeDirectories(temporaryDirectories);
});

function options(overrides: Partial<ResolvedOptions> = {}): ResolvedOptions {
	return {
		directory: 'project',
		slug: 'project',
		repo: 'owner/project',
		brand: 'Quoted " Project',
		yes: true,
		trustTemplate: true,
		skipInstall: false,
		without: [],
		dryRun: false,
		...overrides
	};
}

function processExists(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitUntil(predicate: () => boolean | Promise<boolean>): Promise<void> {
	for (let attempt = 0; attempt < 200; attempt++) {
		if (await predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error('Condition did not become true.');
}

describe('process contract', () => {
	it('waits for inherited output handles to close after process exit', async () => {
		const child = new EventEmitter() as ChildProcess;
		let settled = false;
		const waiting = waitForChild(child).then((result) => {
			settled = true;
			return result;
		});

		child.emit('exit', 0, null);
		await new Promise((resolve) => setImmediate(resolve));
		expect(settled).toBe(false);
		child.emit('close', 0, null);
		await expect(waiting).resolves.toEqual({ code: 0, signal: null });
	});

	it('filters ambient secrets and preload controls while retaining required OS values', () => {
		expect(
			filteredEnvironment({
				PATH: '/bin',
				HOME: '/home/test',
				LANG: 'en_US.UTF-8',
				APP_SECRET: 'not-forwarded',
				NODE_OPTIONS: '--require unwanted',
				BUN_CONFIG_TOKEN: 'not-forwarded'
			})
		).toEqual({
			PATH: path.resolve('/bin'),
			HOME: '/home/test',
			LANG: 'en_US.UTF-8',
			HUSKY: '0'
		});
	});

	it('uses the selected platform contract for PATH normalization', () => {
		expect(
			filteredEnvironment(
				{ PATH: String.raw`tools;C:\shared;;D:\bin` },
				String.raw`C:\workspace\app`,
				'win32'
			).PATH
		).toBe(
			[
				String.raw`C:\workspace\app\tools`,
				String.raw`C:\shared`,
				String.raw`C:\workspace\app`,
				String.raw`D:\bin`
			].join(';')
		);
		expect(filteredEnvironment({ PATH: 'tools:/bin' }, '/workspace/app', 'linux').PATH).toBe(
			'/workspace/app/tools:/bin'
		);
	});

	it('keeps the Windows wrapper host environment separate from the managed child', () => {
		const child = { PATH: String.raw`C:\filtered`, HUSKY: '0' };
		const wrapper = spawnEnvironment(child, 'win32', {
			PATH: String.raw`C:\host`,
			SYSTEMROOT: String.raw`C:\Windows`,
			APP_SECRET: 'wrapper-only'
		});

		expect(wrapper).toEqual({
			PATH: String.raw`C:\filtered`,
			SYSTEMROOT: String.raw`C:\Windows`,
			APP_SECRET: 'wrapper-only',
			HUSKY: '0'
		});
		expect(child).toEqual({ PATH: String.raw`C:\filtered`, HUSKY: '0' });
		expect(spawnEnvironment(child, 'linux', { APP_SECRET: 'not-forwarded' })).toBe(child);
	});

	it('rejects a missing Bun executable before target writes', async () => {
		await expect(
			resolveBunExecutable({ PATH: '' }, process.cwd(), process.platform, null)
		).rejects.toThrow('Bun');
	});

	it('resolves relative PATH entries against the original CLI cwd', async ({ signal }) => {
		const originalCwd = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-relative-path-'));
		temporaryDirectories.push(originalCwd);
		const tools = path.join(originalCwd, 'tools');
		const childCwd = path.join(originalCwd, 'target');
		await mkdir(tools);
		await mkdir(childCwd);
		const executableName = process.platform === 'win32' ? 'bun.exe' : 'bun';
		const fixtureBun = path.join(tools, executableName);
		if (process.platform === 'win32') {
			await copyFile(process.execPath, fixtureBun);
			await chmod(fixtureBun, 0o755);
		} else {
			await symlink(process.execPath, fixtureBun);
		}

		const resolved = await resolveBunExecutable(
			{ PATH: 'tools' },
			originalCwd,
			process.platform,
			null
		);
		expect(resolved).toBe(fixtureBun);
		expect(filteredEnvironment({ PATH: 'tools' }, originalCwd).PATH).toBe(tools);
		const environment = filteredEnvironment(process.env, originalCwd);
		const result = await childWork(signal, () =>
			runProcess(
				{
					command: resolved,
					args: ['-e', 'process.stdout.write(process.cwd())'],
					env: environment
				},
				{ cwd: childCwd, env: environment, signal, capture: true }
			)
		);
		expect(result).toMatchObject({ code: 0, stdout: await realpath(childCwd) });
	});

	it('treats an exactly empty PATH as the original CLI cwd', async () => {
		const originalCwd = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-empty-path-only-'));
		temporaryDirectories.push(originalCwd);
		const executableName = process.platform === 'win32' ? 'bun.exe' : 'bun';
		const fixtureBun = path.join(originalCwd, executableName);
		if (process.platform === 'win32') {
			await copyFile(process.execPath, fixtureBun);
			await chmod(fixtureBun, 0o755);
		} else {
			await symlink(process.execPath, fixtureBun);
		}

		await expect(
			resolveBunExecutable({ PATH: '' }, originalCwd, process.platform, null)
		).resolves.toBe(fixtureBun);
	});

	it('treats an empty PATH component as the original CLI cwd', async () => {
		const originalCwd = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-empty-path-'));
		temporaryDirectories.push(originalCwd);
		const executableName = process.platform === 'win32' ? 'bun.exe' : 'bun';
		const fixtureBun = path.join(originalCwd, executableName);
		if (process.platform === 'win32') {
			await copyFile(process.execPath, fixtureBun);
			await chmod(fixtureBun, 0o755);
		} else {
			await symlink(process.execPath, fixtureBun);
		}
		const missing = path.join(originalCwd, 'missing');

		await expect(
			resolveBunExecutable(
				{ PATH: `${path.delimiter}${missing}` },
				originalCwd,
				process.platform,
				null
			)
		).resolves.toBe(fixtureBun);
	});

	it.each(['1.4.0', '1.4.10', '2.0.0'])('accepts Bun %s', (version) => {
		expect(() => assertSupportedBunVersion(version)).not.toThrow();
	});

	it.each(['1.3.14', '1.3.99', '0.9.9'])(
		'rejects Bun %s with the version it requires',
		(version) => {
			expect(() => assertSupportedBunVersion(version)).toThrow(
				'Bun 1.4.0 or newer is required for setup and installation. Run "bun upgrade" or install it from https://bun.com/docs/installation.'
			);
		}
	);

	it('rejects an unrecognized Bun version', () => {
		expect(() => assertSupportedBunVersion('invalid')).toThrow(
			'Bun returned an unrecognized version.'
		);
	});

	it('requires the Bun version the template declares, and the pinned Bun meets it', async () => {
		const read = (relative: string) => readFile(new URL(relative, import.meta.url), 'utf8');
		const [rootManifest, creatorManifest, rootReadme, creatorReadme] = await Promise.all([
			read('../../../package.json'),
			read('../package.json'),
			read('../../../README.md'),
			read('../README.md')
		]);
		const root: { engines?: { bun?: string }; packageManager?: string } = JSON.parse(rootManifest);
		const creator: { engines?: { bun?: string } } = JSON.parse(creatorManifest);
		const minimum = /^>=(\d+\.\d+\.\d+)$/.exec(root.engines?.bun ?? '')?.[1];
		const pinned = /^bun@(\d+\.\d+\.\d+)$/.exec(root.packageManager ?? '')?.[1];

		expect(minimum).toBeDefined();
		expect(pinned).toBeDefined();
		expect(creator.engines?.bun).toBe(`>=${minimum}`);
		expect(rootReadme).toContain(`Bun ${minimum} or newer`);
		expect(creatorReadme).toContain(`Bun ${minimum} or newer`);
		expect(() => assertSupportedBunVersion(minimum!)).not.toThrow();
		expect(() => assertSupportedBunVersion('0.0.0')).toThrow(`Bun ${minimum} or newer`);
		expect(() => assertSupportedBunVersion(pinned!)).not.toThrow();
	});

	it('keeps setup arguments as exact argv values', () => {
		expect(
			setupArguments(
				options({
					company: 'Company & Sons',
					operator: 'Operator Name',
					street: 'Unicode Straße 1',
					postalCode: '50667',
					city: 'Köln',
					country: 'DE',
					email: 'local@example.test'
				}),
				2
			)
		).toEqual([
			'run',
			'setup',
			'--slug=project',
			'--repo=owner/project',
			'--brand=Quoted " Project',
			'--company=Company & Sons',
			'--operator=Operator Name',
			'--street=Unicode Straße 1',
			'--postal-code=50667',
			'--city=Köln',
			'--country=DE',
			'--email=local@example.test'
		]);
	});

	it.each([
		{ docs: undefined, flags: [] },
		{ docs: 'on', flags: ['--with-docs'] },
		{ docs: 'off', flags: ['--without-docs'] }
	] as const)('hands setup $flags for the docs choice $docs', ({ docs, flags }) => {
		expect(
			setupArguments(options({ docs }), 2, { sets: [TESTS], archiveList: '/list.json' }).filter(
				(argument) => argument.endsWith('-docs')
			)
		).toEqual(flags);
	});

	it.each([
		{ sets: ['tests'], flags: ['--without-tests'] },
		{ sets: ['demo-chat'], flags: ['--without=demo-chat'] },
		{ sets: ['demo-chat', 'tests'], flags: ['--without=demo-chat', '--without-tests'] }
	])('hands setup $flags and the file list to leave out $sets', ({ sets, flags }) => {
		expect(
			setupArguments(options(), 3, {
				sets: sets as SetName[],
				archiveList: '/list.json'
			}).slice(-flags.length - 1)
		).toEqual([...flags, '--archive-files=/list.json']);
	});

	it('runs public setup before frozen installation and marks setup completion between them', async () => {
		const events: string[] = [];
		const run = vi.fn<typeof runProcess>(async (command) => {
			events.push(command.args.join(' '));
			return { code: 0, stdout: '', stderr: '' };
		});
		await expect(
			runSetupAndInstall({
				bun: '/bin/bun',
				environment: { PATH: '/bin', HUSKY: '0' },
				target: '/target',
				options: options(),
				version: 2,
				signal: new AbortController().signal,
				onSetupComplete: async () => {
					events.push('setup-complete');
				},
				run
			})
		).resolves.toBe('ready');
		expect(events).toEqual([
			'run setup --slug=project --repo=owner/project --brand=Quoted " Project',
			'setup-complete',
			'install --frozen-lockfile'
		]);
	});

	it('installs the deploy stack in infra/ after the project when the template has one', async () => {
		const target = await mkdtemp(path.join(tmpdir(), 'creator-infra-'));
		temporaryDirectories.push(target);
		await mkdir(path.join(target, 'infra'));
		await writeFile(path.join(target, 'infra', 'package.json'), '{}');
		const events: string[] = [];
		const run = vi.fn<typeof runProcess>(async (command, context) => {
			events.push(
				`${path.relative(target, context.cwd ?? target) || '.'}: ${command.args.join(' ')}`
			);
			return { code: 0, stdout: '', stderr: '' };
		});
		await runSetupAndInstall({
			bun: '/bin/bun',
			environment: { PATH: '/bin', HUSKY: '0' },
			target,
			options: options(),
			version: 3,
			signal: new AbortController().signal,
			onSetupComplete: async () => {},
			run
		});
		expect(events.slice(1)).toEqual([
			'.: install',
			'.: install --frozen-lockfile',
			'.: install --frozen-lockfile --cwd infra'
		]);
	});

	it('reports the failing child phase and does not skip setup', async () => {
		const setupFailure = vi
			.fn<typeof runProcess>()
			.mockResolvedValue({ code: 7, stdout: '', stderr: '' });
		await expect(
			runSetupAndInstall({
				bun: '/bin/bun',
				environment: {},
				target: '/target',
				options: options(),
				version: 2,
				signal: new AbortController().signal,
				onSetupComplete: async () => {
					throw new Error('must not run');
				},
				run: setupFailure
			})
		).rejects.toThrow('Template setup failed with exit code 7');

		const installFailure = vi
			.fn<typeof runProcess>()
			.mockResolvedValueOnce({ code: 0, stdout: '', stderr: '' })
			.mockResolvedValueOnce({ code: 9, stdout: '', stderr: '' });
		await expect(
			runSetupAndInstall({
				bun: '/bin/bun',
				environment: {},
				target: '/target',
				options: options(),
				version: 2,
				signal: new AbortController().signal,
				onSetupComplete: async () => {},
				run: installFailure
			})
		).rejects.toThrow('Dependency installation failed with exit code 9');
	});

	it('runs setup but not install for --skip-install', async () => {
		const run = vi.fn<typeof runProcess>().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
		await expect(
			runSetupAndInstall({
				bun: '/bin/bun',
				environment: {},
				target: '/target',
				options: options({ skipInstall: true }),
				version: 2,
				signal: new AbortController().signal,
				onSetupComplete: async () => {},
				run
			})
		).resolves.toBe('needs-install');
		expect(run).toHaveBeenCalledOnce();
	});

	it('uses ignored stdin and the provided filtered environment', async ({ signal }) => {
		const environment = {
			...filteredEnvironment({
				...process.env,
				ONLY_THIS: 'yes',
				APP_SECRET: 'not-forwarded'
			}),
			ONLY_THIS: 'yes'
		};
		const result = await childWork(signal, () =>
			runProcess(
				{
					command: process.execPath,
					args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
					env: environment
				},
				{
					env: environment,
					hostEnvironment: { ...process.env, APP_SECRET: 'wrapper-canary' },
					signal,
					capture: true
				}
			)
		);
		expect(result.code).toBe(0);
		expect(result.stderr).toBe('');
		expect(result.stdout).not.toBe('');
		const childEnvironment = JSON.parse(result.stdout);
		expect(childEnvironment.ONLY_THIS).toBe('yes');
		expect(childEnvironment.APP_SECRET).toBeUndefined();
	});

	it.runIf(process.platform !== 'win32')(
		'aborts the complete POSIX process group and returns 130',
		async ({ signal }) => {
			const directory = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-process-'));
			temporaryDirectories.push(directory);
			const pidFile = path.join(directory, 'descendant.pid');
			const script = [
				"const {spawn}=require('node:child_process')",
				"const {writeFileSync}=require('node:fs')",
				"process.on('SIGTERM',()=>{})",
				"const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'])",
				`writeFileSync(${JSON.stringify(pidFile)},String(child.pid))`,
				'setInterval(()=>{},1000)'
			].join(';');
			const controller = new AbortController();
			const running = childWork(signal, () =>
				runProcess(
					{ command: process.execPath, args: ['-e', script], env: { PATH: process.env.PATH } },
					{
						env: { PATH: process.env.PATH },
						signal: AbortSignal.any([signal, controller.signal]),
						capture: true
					}
				)
			);
			await waitUntil(async () => {
				try {
					return (await readFile(pidFile, 'utf8')).length > 0;
				} catch {
					return false;
				}
			});
			const descendant = Number(await readFile(pidFile, 'utf8'));
			controller.abort();
			await expect(running).resolves.toMatchObject({ code: 130 });
			await waitUntil(() => !processExists(descendant));
			expect(processExists(descendant)).toBe(false);
		},
		10_000
	);
});
