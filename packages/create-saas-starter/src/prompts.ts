import * as clack from '@clack/prompts';
import {
	deriveSlug,
	hasUnsafeTextControl,
	isValidContactEmail,
	isValidCountryCode,
	isValidRepository,
	isValidSlug,
	normalizeMultilineText,
	DOCS_FLAGS,
	type CliOptions,
	type DocsChoice,
	type SetName,
	type TemplateSetupFlag,
	UsageError,
	validateProvidedValues
} from './options.js';

export class PromptCancelledError extends Error {}

export interface ResolvedOptions {
	directory: string;
	slug: string;
	repo: string;
	brand: string;
	company?: string;
	operator?: string;
	street?: string;
	postalCode?: string;
	city?: string;
	country?: string;
	email?: string;
	ref?: string;
	yes: boolean;
	trustTemplate: boolean;
	skipInstall: boolean;
	without: readonly SetName[];
	docs?: DocsChoice;
	dryRun: boolean;
}

export interface PromptAdapter {
	text: typeof clack.text;
	confirm: typeof clack.confirm;
	isCancel: typeof clack.isCancel;
	cancel: typeof clack.cancel;
}

const defaultPrompts: PromptAdapter = {
	text: clack.text,
	confirm: clack.confirm,
	isCancel: clack.isCancel,
	cancel: clack.cancel
};

export function isNonInteractive(
	options: CliOptions,
	input: NodeJS.ReadStream = process.stdin,
	environment: NodeJS.ProcessEnv = process.env
): boolean {
	return (
		options.yes || !input.isTTY || (environment.CI !== undefined && environment.CI !== 'false')
	);
}

function required(value: string | symbol, prompts: PromptAdapter): string {
	if (typeof value === 'symbol') {
		prompts.cancel('Scaffolding cancelled.');
		throw new PromptCancelledError('Scaffolding cancelled.');
	}
	const normalized = value.trim();
	if (normalized === '') throw new UsageError('A required prompt returned an empty value.');
	return normalized;
}

function optional(value: string | symbol, prompts: PromptAdapter): string | undefined {
	if (typeof value === 'symbol') {
		prompts.cancel('Scaffolding cancelled.');
		throw new PromptCancelledError('Scaffolding cancelled.');
	}
	const normalized = value.trim();
	return normalized === '' ? undefined : normalized;
}

function hasUnsafeControl(value: string | undefined, allowLineFeeds = false): boolean {
	return value === undefined ? false : hasUnsafeTextControl(value, allowLineFeeds);
}

async function promptText(
	prompts: PromptAdapter,
	signal: AbortSignal | undefined,
	message: string,
	options: {
		initialValue?: string;
		placeholder?: string;
		validate?: (value: string | undefined) => string | undefined;
	} = {}
): Promise<string> {
	return required(await prompts.text({ message, ...options, signal }), prompts);
}

async function promptOptional(
	prompts: PromptAdapter,
	signal: AbortSignal | undefined,
	message: string,
	value: string | undefined,
	validate?: (value: string | undefined) => string | undefined,
	multiline = false
): Promise<string | undefined> {
	const normalize = (candidate: string) =>
		multiline ? normalizeMultilineText(candidate) : candidate;
	if (value !== undefined) return normalize(value);
	const resolved = optional(
		await prompts.text({
			message,
			signal,
			placeholder: 'Leave blank to use the setup default',
			validate: (candidate) =>
				candidate === undefined || candidate.trim() === ''
					? undefined
					: validate?.(normalize(candidate))
		}),
		prompts
	);
	return resolved === undefined ? undefined : normalize(resolved);
}

export async function resolveOptions(
	options: CliOptions,
	configuration: {
		interactive?: boolean;
		prompts?: PromptAdapter;
		signal?: AbortSignal;
	} = {}
): Promise<ResolvedOptions> {
	options = {
		...options,
		company: options.company === undefined ? undefined : normalizeMultilineText(options.company)
	};
	validateProvidedValues(options);
	const prompts = configuration.prompts ?? defaultPrompts;
	const signal = configuration.signal;
	const interactive = configuration.interactive ?? !isNonInteractive(options);

	if (!interactive) {
		if (!options.directory) throw new UsageError('A target directory is required without prompts.');
		if (!options.repo) throw new UsageError('--repo is required without prompts.');
		const slug = options.slug ?? deriveSlug(options.directory);
		if (!slug)
			throw new UsageError('--slug is required when it cannot be derived from the directory.');
		const resolved = {
			...options,
			directory: options.directory,
			repo: options.repo,
			slug,
			brand: options.brand ?? slug
		};
		validateProvidedValues(resolved);
		return resolved;
	}

	const directory =
		options.directory ??
		(await promptText(prompts, signal, 'Where should the project be created?', {
			placeholder: 'my-saas-app'
		}));
	const slug =
		options.slug ??
		(await promptText(prompts, signal, 'Project slug', {
			initialValue: deriveSlug(directory),
			validate: (value) =>
				isValidSlug(value ?? '')
					? undefined
					: 'Use 1-63 lowercase letters, numbers, or inner hyphens.'
		}));
	const repo =
		options.repo ??
		(await promptText(prompts, signal, 'GitHub repository for project branding (owner/name)', {
			validate: (value) =>
				isValidRepository(value ?? '') ? undefined : 'Use a portable GitHub owner/name value.'
		}));
	const brand =
		options.brand ??
		(await promptText(prompts, signal, 'Brand display name', {
			initialValue: slug,
			validate: (value) =>
				hasUnsafeControl(value) ? 'Use text without line breaks or unsafe controls.' : undefined
		}));
	const singleLine = (value: string | undefined) =>
		hasUnsafeControl(value) ? 'Use text without line breaks or unsafe controls.' : undefined;
	const multiline = (value: string | undefined) =>
		hasUnsafeControl(value, true) ? 'Use text without unsafe controls.' : undefined;
	const company = await promptOptional(
		prompts,
		signal,
		'Legal company name',
		options.company,
		multiline,
		true
	);
	const operator = await promptOptional(
		prompts,
		signal,
		'Legal operator name',
		options.operator,
		singleLine
	);
	const street = await promptOptional(
		prompts,
		signal,
		'Legal street address',
		options.street,
		singleLine
	);
	const postalCode = await promptOptional(
		prompts,
		signal,
		'Legal postal code',
		options.postalCode,
		singleLine
	);
	const city = await promptOptional(prompts, signal, 'Legal city', options.city, singleLine);
	const country = await promptOptional(
		prompts,
		signal,
		'Legal country code (two letters, such as US)',
		options.country,
		(value) =>
			isValidCountryCode(value ?? '') ? undefined : 'Use two uppercase letters, such as US or DE.'
	);
	const email = await promptOptional(
		prompts,
		signal,
		'Legal contact email',
		options.email,
		(value) =>
			isValidContactEmail(value ?? '') ? undefined : 'Use the supported user@domain.tld format.'
	);

	const resolved: ResolvedOptions = {
		...options,
		directory,
		slug,
		repo,
		brand,
		company,
		operator,
		street,
		postalCode,
		city,
		country,
		email
	};
	validateProvidedValues(resolved);
	return resolved;
}

export async function confirmTemplateTrust(
	sha: string,
	interactive: boolean,
	alreadyTrusted: boolean,
	signal?: AbortSignal,
	prompts: PromptAdapter = defaultPrompts
): Promise<void> {
	if (alreadyTrusted) return;
	if (!interactive) {
		throw new UsageError('Template execution requires explicit --trust-template.');
	}
	const answer = await prompts.confirm({
		message: `Trust and execute github.com/stickerdaniel/saas-starter at commit ${sha}?`,
		signal,
		initialValue: false,
		active: 'Trust',
		inactive: 'Do not trust'
	});
	if (prompts.isCancel(answer)) {
		prompts.cancel('Scaffolding cancelled.');
		throw new PromptCancelledError('Scaffolding cancelled.');
	}
	if (!answer) throw new UsageError('Template trust was not granted.');
}

export async function chooseDocs(
	revision: string,
	setupFlags: readonly TemplateSetupFlag[],
	explicit: DocsChoice | undefined,
	interactive: boolean,
	signal?: AbortSignal,
	prompts: PromptAdapter = defaultPrompts
): Promise<DocsChoice | undefined> {
	if (explicit !== undefined) {
		const flag = DOCS_FLAGS[explicit];
		if (!setupFlags.includes(flag)) {
			throw new Error(
				`Template revision ${revision} cannot take --${flag}: its package.json has no "${flag}" in templateSetupFlags.`
			);
		}
		return explicit;
	}
	if (!interactive || !Object.values(DOCS_FLAGS).every((flag) => setupFlags.includes(flag))) {
		return undefined;
	}
	const answer = await prompts.confirm({
		message: 'Publish the starter docs at /docs?',
		signal,
		initialValue: true
	});
	if (prompts.isCancel(answer)) {
		prompts.cancel('Scaffolding cancelled.');
		throw new PromptCancelledError('Scaffolding cancelled.');
	}
	return answer ? 'on' : 'off';
}
