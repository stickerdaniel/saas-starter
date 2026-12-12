import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as clack from '@clack/prompts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenForInterrupt, runCli } from '../src/index.js';
import { deriveSlug, parseCliOptions, UsageError, validateProvidedValues } from '../src/options.js';
import {
	confirmTemplateTrust,
	PromptCancelledError,
	resolveOptions,
	type PromptAdapter
} from '../src/prompts.js';
import { inspectTarget } from '../src/target.js';
import { tarGz, validTemplateEntries } from './archive-fixture.js';
import { cliChildWork, removeDirectories, settleChildWork } from './child-work.js';

class PromptInput extends Readable {
	isTTY = true;
	rawMode = false;

	_read() {}

	setRawMode(value: boolean) {
		this.rawMode = value;
		return this;
	}
}

class PromptOutput extends Writable {
	isTTY = false;
	columns = 80;
	rows = 20;
	_write(_chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
		callback();
	}
}

function responseFromBuffer(buffer: Buffer): Response {
	const body = buffer.buffer.slice(
		buffer.byteOffset,
		buffer.byteOffset + buffer.byteLength
	) as ArrayBuffer;
	return new Response(body);
}

function realPromptAdapter(
	input: PromptInput,
	output: PromptOutput,
	hooks: { text?: () => void; confirm?: () => void } = {}
): PromptAdapter {
	return {
		text: (options) => {
			hooks.text?.();
			return clack.text({ ...options, input, output });
		},
		confirm: (options) => {
			hooks.confirm?.();
			return clack.confirm({ ...options, input, output });
		},
		isCancel: clack.isCancel,
		cancel: vi.fn()
	};
}

const temporaryDirectories: string[] = [];
afterEach(async () => {
	await settleChildWork();
	vi.restoreAllMocks();
	await removeDirectories(temporaryDirectories);
});

describe('parseCliOptions', () => {
	it('parses the documented options', () => {
		expect(
			parseCliOptions([
				'app',
				'--slug',
				'app',
				'--repo',
				'owner/app',
				'--brand',
				'App',
				'--company',
				'Company',
				'--operator',
				'Operator',
				'--street',
				'1 Main Street',
				'--postal-code',
				'12345',
				'--city',
				'City',
				'--country',
				'US',
				'--email',
				'local@example.test',
				'--ref',
				'release',
				'--yes',
				'--trust-template',
				'--skip-install'
			])
		).toMatchObject({
			directory: 'app',
			slug: 'app',
			repo: 'owner/app',
			brand: 'App',
			street: '1 Main Street',
			postalCode: '12345',
			city: 'City',
			country: 'US',
			ref: 'release',
			yes: true,
			trustTemplate: true,
			skipInstall: true
		});
	});

	it('matches the template setup validation subset', () => {
		expect(() =>
			validateProvidedValues({
				slug: 'project',
				repo: 'owner/project',
				brand: 'Project',
				company: 'Company\nDivision',
				operator: 'Operator',
				street: 'Straße 1',
				postalCode: '12345',
				city: 'Köln',
				country: 'DE',
				email: "d'éveloper+local@exämple.test",
				ref: 'release/v1'
			})
		).not.toThrow();
	});

	it('rejects the replaced --address option with the field options', () => {
		expect(() => parseCliOptions(['--address', 'Line 1'])).toThrow(
			'--address was replaced by --street, --postal-code, --city, and --country.'
		);
	});

	it.each([
		{ argv: [], docs: undefined },
		{ argv: ['--with-docs'], docs: 'on' },
		{ argv: ['--without-docs'], docs: 'off' }
	])('reads the docs choice $docs from $argv', ({ argv, docs }) => {
		expect(parseCliOptions(argv).docs).toBe(docs);
	});

	it.each([
		['--with-docs', '--without-docs'],
		['--without-docs', '--with-docs']
	])('rejects %s with %s as a usage error', (...argv) => {
		expect(() => parseCliOptions(argv)).toThrow(
			new UsageError('--with-docs and --without-docs exclude each other.')
		);
	});

	it.each([
		['street', 'Line 1\nLine 2'],
		['postal-code', '12345\n67890'],
		['city', 'Berlin\r\nMitte']
	])('rejects a multiline --%s', (option, value) => {
		expect(() => validateProvidedValues(parseCliOptions([`--${option}`, value]))).toThrow(
			`--${option} must be a non-empty single-line value.`
		);
	});

	it.each(['us', 'USA', 'U1'])(
		'rejects the country %s that is not two uppercase letters',
		(value) => {
			expect(() => validateProvidedValues(parseCliOptions(['--country', value]))).toThrow(
				'--country must be two uppercase letters'
			);
		}
	);

	it('normalizes CRLF in multiline argv values and rejects bare carriage returns', () => {
		expect(parseCliOptions(['--company', 'Company\r\nDivision'])).toMatchObject({
			company: 'Company\nDivision'
		});
		expect(() =>
			validateProvidedValues({
				brand: 'Project',
				company: 'Company\rDivision'
			})
		).toThrow('--company');
	});

	it.each([
		['escape', 0x1b],
		['bell', 0x07],
		['line separator', 0x2028],
		['paragraph separator', 0x2029],
		['right-to-left override', 0x202e]
	])('rejects %s in every free-text argv value', (_name, code) => {
		const control = String.fromCodePoint(code);
		for (const option of ['brand', 'company', 'operator', 'street', 'city', 'ref'] as const) {
			expect(() =>
				validateProvidedValues({
					slug: 'project',
					repo: 'owner/project',
					brand: 'Project',
					[option]: `before${control}after`
				})
			).toThrow(`--${option}`);
		}
	});

	it.each([
		{ argv: [], without: [] },
		{ argv: ['--without-tests'], without: ['tests'] },
		{ argv: ['--without', 'tests'], without: ['tests'] },
		{ argv: ['--without', 'a-chat', '--without=b2'], without: ['a-chat', 'b2'] },
		{ argv: ['--without', 'a-chat', '--without-tests'], without: ['a-chat', 'tests'] }
	])('reads the sets $without to leave out from $argv', ({ argv, without }) => {
		expect(parseCliOptions(argv).without).toEqual(without);
	});

	it.each([
		[['--without', 'a-chat', '--without', 'a-chat'], '--without a-chat may only be provided once.'],
		[
			['--without', 'tests', '--without-tests'],
			'--without tests may only be provided once, and --without-tests means --without tests.'
		],
		[['--without-tests', '--without-tests'], '--without-tests may only be provided once.'],
		[['--without='], '--without must not be empty.'],
		[['--without', 'A_Chat'], '--without "A_Chat" is no set name.'],
		[['--without', '-chat'], /argument is ambiguous|is no set name/]
	])('refuses the omission %j', (argv, message) => {
		expect(() => parseCliOptions(argv)).toThrow(message);
	});

	it.each([
		[['--unknown'], /Unknown option/],
		[['one', 'two'], /Only one target/],
		[['--repo', 'owner/one', '--repo', 'owner/two'], /only be provided once/],
		[['-h', '--help'], /only be provided once/],
		[['--slug', ''], /must not be empty/],
		[['--ref='], /must not be empty/],
		[['--ref', 'one', '--ref', 'two'], /only be provided once/],
		[['--yes=false'], /does not take an argument/],
		[['-v'], /Unknown option/]
	])('rejects invalid argv %#', (argv, message) => {
		expect(() => parseCliOptions(argv)).toThrow(message);
	});
});

describe('option resolution and trust', () => {
	it('derives the slug and brand but never invents the repository owner', async () => {
		const parsed = parseCliOptions(['my-app', '--repo', 'owner/my-app', '--yes']);
		await expect(resolveOptions(parsed, { interactive: false })).resolves.toMatchObject({
			directory: 'my-app',
			slug: 'my-app',
			brand: 'my-app',
			repo: 'owner/my-app'
		});
		await expect(
			resolveOptions(parseCliOptions(['my-app', '--yes']), { interactive: false })
		).rejects.toThrow('--repo is required');
	});

	it('derives target names with the same platform path semantics as target inspection', () => {
		expect(deriveSlug(String.raw`parent\my-app`, 'win32')).toBe('my-app');
		expect(deriveSlug(String.raw`bad\name`, 'linux')).toBeUndefined();
		expect(deriveSlug('parent/my-app', 'linux')).toBe('my-app');
	});

	it('requires explicit trust without prompts even with --yes', async () => {
		await expect(confirmTemplateTrust('a'.repeat(40), false, false)).rejects.toThrow(
			'--trust-template'
		);
		await expect(confirmTemplateTrust('a'.repeat(40), false, true)).resolves.toBeUndefined();
	});

	it('applies the safe-text contract to every interactive free-text prompt', async () => {
		const escape = String.fromCodePoint(0x1b);
		const bell = String.fromCodePoint(0x07);
		const lineSeparator = String.fromCodePoint(0x2028);
		const rightToLeftOverride = String.fromCodePoint(0x202e);
		const unsafeByMessage = new Map([
			['Brand display name', `before${escape}after`],
			['Legal company name', `before${bell}after`],
			['Legal operator name', `before${rightToLeftOverride}after`],
			['Legal street address', `before${lineSeparator}after`],
			['Legal postal code', `before${escape}after`],
			['Legal city', `before${bell}after`],
			['Legal country code (two letters, such as US)', 'de']
		]);
		const responseByMessage = new Map([
			['Brand display name', 'Project'],
			['Legal company name', 'Company\r\nDivision'],
			['Legal operator name', 'Operator'],
			['Legal street address', '1 Main Street'],
			['Legal postal code', '12345'],
			['Legal city', 'City'],
			['Legal country code (two letters, such as US)', 'US']
		]);
		const prompts: PromptAdapter = {
			text: async (options) => {
				const message = String(options.message);
				const unsafe = unsafeByMessage.get(message);
				if (unsafe !== undefined) {
					expect(typeof options.validate).toBe('function');
					if (typeof options.validate === 'function')
						expect(options.validate(unsafe)).toBeDefined();
				}
				return responseByMessage.get(message) ?? '';
			},
			confirm: async () => true,
			isCancel: clack.isCancel,
			cancel: vi.fn()
		};

		await expect(
			resolveOptions(
				parseCliOptions([
					'project',
					'--slug',
					'project',
					'--repo',
					'owner/project',
					'--email',
					'contact@example.test'
				]),
				{ interactive: true, prompts }
			)
		).resolves.toMatchObject({
			brand: 'Project',
			company: 'Company\nDivision',
			operator: 'Operator',
			street: '1 Main Street',
			postalCode: '12345',
			city: 'City',
			country: 'US'
		});
	});

	it('tells the user that a blank legal answer takes the setup default', async () => {
		const placeholderByMessage = new Map<string, string | undefined>();
		const prompts: PromptAdapter = {
			text: async (options) => {
				placeholderByMessage.set(String(options.message), options.placeholder);
				return '';
			},
			confirm: async () => true,
			isCancel: clack.isCancel,
			cancel: vi.fn()
		};

		await resolveOptions(
			parseCliOptions(['project', '--slug', 'project', '--repo', 'owner/project', '--brand', 'P']),
			{ interactive: true, prompts }
		);

		expect(Object.fromEntries(placeholderByMessage)).toEqual({
			'Legal company name': 'Leave blank to use the setup default',
			'Legal operator name': 'Leave blank to use the setup default',
			'Legal street address': 'Leave blank to use the setup default',
			'Legal postal code': 'Leave blank to use the setup default',
			'Legal city': 'Leave blank to use the setup default',
			'Legal country code (two letters, such as US)': 'Leave blank to use the setup default',
			'Legal contact email': 'Leave blank to use the setup default'
		});
	});

	it('uses the real Clack cancellation result at every prompt boundary', async () => {
		const input = new PromptInput();
		const output = new PromptOutput();
		const pending = clack.text({ message: 'Cancel', input, output });
		input.emit('keypress', '', { name: 'escape' });
		const cancellation = await pending;
		expect(clack.isCancel(cancellation)).toBe(true);
		const prompts: PromptAdapter = {
			text: async () => cancellation,
			confirm: clack.confirm,
			isCancel: clack.isCancel,
			cancel: vi.fn()
		};
		await expect(
			resolveOptions(parseCliOptions([]), { interactive: true, prompts })
		).rejects.toBeInstanceOf(PromptCancelledError);
		expect(prompts.cancel).toHaveBeenCalledOnce();
	});
});

describe('side-effect-free commands', () => {
	it('keeps the interrupt listener installed through repeated SIGINT events', () => {
		const emitter = new EventEmitter();
		const listener = vi.fn();
		const remove = listenForInterrupt(listener, emitter);

		emitter.emit('SIGINT');
		emitter.emit('SIGINT');
		expect(listener).toHaveBeenCalledTimes(2);
		expect(emitter.listenerCount('SIGINT')).toBe(1);
		remove();
		expect(emitter.listenerCount('SIGINT')).toBe(0);
	});

	it('rejects --with-docs with --without-docs before Bun or network access', async () => {
		const messages: string[] = [];
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('fetch must not run'));
		const code = await runCli(
			['project', '--repo', 'owner/project', '--with-docs', '--without-docs'],
			{
				stdout: (message) => messages.push(message),
				stderr: (message) => messages.push(message),
				stdin: process.stdin,
				environment: {},
				cwd: process.cwd()
			}
		);
		expect(code).toBe(1);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(messages).toEqual([
			'Error: --with-docs and --without-docs exclude each other.\nRun create-saas-starter --help for usage.'
		]);
	});

	it.each(['--help', '--version'])('runs %s without Bun or network access', async (option) => {
		const messages: string[] = [];
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('fetch must not run'));
		const code = await runCli([option], {
			stdout: (message) => messages.push(message),
			stderr: (message) => messages.push(message),
			stdin: process.stdin,
			environment: {},
			cwd: process.cwd()
		});
		expect(code).toBe(0);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(messages).not.toEqual([]);
	});
});

describe('interrupt handling', () => {
	it('cancels a waiting real text prompt without orphaned listeners', async () => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-text-sigint-'));
		temporaryDirectories.push(parent);
		const input = new PromptInput();
		const output = new PromptOutput();
		let announceStarted!: () => void;
		const started = new Promise<void>((resolve) => (announceStarted = resolve));
		const interrupts = new EventEmitter();
		const baselineListeners = process.listenerCount('SIGINT');
		const running = runCli([], {
			stdout: () => {},
			stderr: () => {},
			stdin: input as unknown as NodeJS.ReadStream,
			environment: { ...process.env, CI: 'false' },
			cwd: parent,
			prompts: realPromptAdapter(input, output, { text: announceStarted }),
			interrupts
		});
		await started;
		expect(input.listenerCount('keypress')).toBeGreaterThan(0);

		interrupts.emit('SIGINT');
		interrupts.emit('SIGINT');
		await expect(running).resolves.toBe(130);
		expect(input.listenerCount('keypress')).toBe(0);
		expect(output.listenerCount('resize')).toBe(0);
		expect(input.rawMode).toBe(false);
		expect(process.listenerCount('SIGINT')).toBe(baselineListeners);
		expect(await readdir(parent)).toEqual([]);
	});

	it('cancels a waiting real trust prompt without claiming the target', async ({ signal }) => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-confirm-sigint-'));
		temporaryDirectories.push(parent);
		const input = new PromptInput();
		const output = new PromptOutput();
		let announceStarted!: () => void;
		const started = new Promise<void>((resolve) => (announceStarted = resolve));
		const archive = tarGz(validTemplateEntries());
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(responseFromBuffer(archive));
		const interrupts = new EventEmitter();
		const baselineListeners = process.listenerCount('SIGINT');
		const running = cliChildWork(signal, interrupts, () =>
			runCli(
				[
					'project',
					'--slug',
					'project',
					'--repo',
					'owner/project',
					'--brand',
					'Project',
					'--company',
					'Company',
					'--operator',
					'Operator',
					'--street',
					'1 Main Street',
					'--postal-code',
					'12345',
					'--city',
					'City',
					'--country',
					'US',
					'--email',
					'contact@example.test'
				],
				{
					stdout: () => {},
					stderr: () => {},
					stdin: input as unknown as NodeJS.ReadStream,
					environment: { ...process.env, CI: 'false' },
					cwd: parent,
					prompts: realPromptAdapter(input, output, { confirm: announceStarted }),
					interrupts
				}
			)
		);
		await started;
		expect(input.listenerCount('keypress')).toBeGreaterThan(0);

		interrupts.emit('SIGINT');
		interrupts.emit('SIGINT');
		await expect(running).resolves.toBe(130);
		expect(input.listenerCount('keypress')).toBe(0);
		expect(output.listenerCount('resize')).toBe(0);
		expect(input.rawMode).toBe(false);
		expect(process.listenerCount('SIGINT')).toBe(baselineListeners);
		expect(await readdir(parent)).toEqual([]);
	});

	it('returns 130 and leaves no target when repeated SIGINT arrives before claim', async ({
		signal
	}) => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-pre-claim-sigint-'));
		temporaryDirectories.push(parent);
		const messages: string[] = [];
		const archive = tarGz(validTemplateEntries());
		const interrupts = new EventEmitter();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			interrupts.emit('SIGINT');
			interrupts.emit('SIGINT');
			return responseFromBuffer(archive);
		});

		const code = await cliChildWork(signal, interrupts, () =>
			runCli(['project', '--repo', 'owner/project', '--yes', '--trust-template'], {
				stdout: (message) => messages.push(message),
				stderr: (message) => messages.push(message),
				stdin: process.stdin,
				environment: process.env,
				cwd: parent,
				interrupts
			})
		);

		expect(code).toBe(130);
		expect(fetchSpy).toHaveBeenCalledOnce();
		expect(await readdir(parent)).toEqual([]);
		expect(messages.join('\n')).toContain('interrupted');
	});
});

describe('dry run', () => {
	it('returns 130 when interrupted during asynchronous target inspection', async () => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-dry-abort-'));
		temporaryDirectories.push(parent);
		const messages: string[] = [];
		let announceInspected!: () => void;
		let releaseInspection!: () => void;
		const inspected = new Promise<void>((resolve) => (announceInspected = resolve));
		const release = new Promise<void>((resolve) => (releaseInspection = resolve));
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('fetch must not run'));
		const running = runCli(
			['project', '--repo', 'owner/project', '--yes', '--dry-run'],
			{
				stdout: (message) => messages.push(message),
				stderr: (message) => messages.push(message),
				stdin: process.stdin,
				environment: { PATH: '' },
				cwd: parent
			},
			{
				inspectTarget: async (...input) => {
					const target = await inspectTarget(...input);
					announceInspected();
					await release;
					return target;
				}
			}
		);
		await inspected;
		process.emit('SIGINT');
		process.emit('SIGINT');
		releaseInspection();

		await expect(running).resolves.toBe(130);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(await readdir(parent)).toEqual([]);
		expect(messages.some((message) => message.startsWith('Dry run complete'))).toBe(false);
		expect(messages.join('\n')).toContain('interrupted');
	});

	it('does not prompt, fetch, spawn, or write', async () => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-dry-'));
		temporaryDirectories.push(parent);
		const messages: string[] = [];
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('fetch must not run'));
		const code = await runCli(['project', '--repo', 'owner/project', '--yes', '--dry-run'], {
			stdout: (message) => messages.push(message),
			stderr: (message) => messages.push(message),
			stdin: process.stdin,
			environment: { PATH: '' },
			cwd: parent
		});

		expect(code).toBe(0);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(await readdir(parent)).toEqual([]);
		expect(messages.join('\n')).toContain('Dry run complete');
	});

	it('prints the docs flag setup would run with', async () => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-dry-docs-'));
		temporaryDirectories.push(parent);
		const messages: string[] = [];
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('fetch must not run'));
		const code = await runCli(
			['project', '--repo', 'owner/project', '--yes', '--dry-run', '--without-docs'],
			{
				stdout: (message) => messages.push(message),
				stderr: (message) => messages.push(message),
				stdin: process.stdin,
				environment: { PATH: '' },
				cwd: parent
			}
		);

		expect(code).toBe(0);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(await readdir(parent)).toEqual([]);
	});

	it('does not let --yes grant trust or start a download', async () => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-trust-'));
		temporaryDirectories.push(parent);
		const messages: string[] = [];
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('fetch must not run'));
		const code = await runCli(['project', '--repo', 'owner/project', '--yes'], {
			stdout: (message) => messages.push(message),
			stderr: (message) => messages.push(message),
			stdin: process.stdin,
			environment: { PATH: process.env.PATH },
			cwd: parent
		});

		expect(code).toBe(1);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(await readdir(parent)).toEqual([]);
		expect(messages.join('\n')).toContain('--trust-template');
	});

	it('still rejects existing targets', async () => {
		const parent = await mkdtemp(path.join(tmpdir(), 'create-saas-starter-existing-'));
		temporaryDirectories.push(parent);
		const messages: string[] = [];
		await writeFile(path.join(parent, 'project'), 'preserve');
		const code = await runCli(['project', '--repo', 'owner/project', '--yes', '--dry-run'], {
			stdout: (message) => messages.push(message),
			stderr: (message) => messages.push(message),
			stdin: process.stdin,
			environment: {},
			cwd: parent
		});

		expect(code).toBe(1);
		expect(await readFile(path.join(parent, 'project'), 'utf8')).toBe('preserve');
	});
});
