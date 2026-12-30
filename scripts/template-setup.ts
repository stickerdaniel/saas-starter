/**
 * Template setup script: replaces project-specific placeholders after
 * generating a new repo from the GitHub template.
 *
 * Safe to re-run: prompts with current values as defaults.
 *
 * Usage:
 *   bun run setup
 *   bun run setup --slug my-app --repo owner/my-app --brand "My App"
 *
 * Non-interactive mode (piped stdin, CI, agents) requires --slug, --repo, --brand
 * while those still hold their template values. While site.ts still names the
 * template repository, operator, address fields and email without a flag get
 * placeholder values, so a new project never inherits the template operator's
 * identity. After that, setup keeps the current legal.ts values when no flag is given. A legal.ts that
 * still stores the address as one string needs all four address fields first.
 *
 * Runs before dependencies are installed: imports are limited to Node built-ins
 * and dependency-free local modules.
 */

import { spawnSync } from 'child_process';
import {
	accessSync,
	chmodSync,
	constants,
	lstatSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync
} from 'fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { createInterface, type Interface } from 'readline';
import { domainToASCII, pathToFileURL } from 'url';
import { parseArgs } from 'util';
import { isIsoCalendarDate } from '../apps/web/src/lib/content/legal-metadata';
import {
	archiveFiles,
	checkedPath,
	deletePathSets,
	PathSetDeletionError,
	reduceManifest
} from './export-profile';
import {
	inPathSets,
	isPathSetName,
	isPathSetNameList,
	pathSets,
	type PathSetName,
	type Tree
} from '../packages/tooling/src/path-sets';

const ROOT = join(import.meta.dirname, '..');

/** Values that still carry the template identity and must be configured. */
const TEMPLATE_SLUG = 'saas-starter';
const TEMPLATE_REPOSITORY = 'stickerdaniel/saas-starter';
const TEMPLATE_BRAND = 'SaaS Starter';

/** The legal identity a first setup writes for every value that no flag or answer supplies. */
const PLACEHOLDER_IDENTITY = {
	operatorName: 'Max Mustermann',
	address: {
		streetAddress: 'Musterstraße 1',
		postalCode: '12345',
		addressLocality: 'Musterstadt',
		addressCountry: 'DE'
	},
	email: 'max@example.com'
} as const satisfies { operatorName: string; address: AddressFields; email: string };

function normalizeFlag(v: unknown): string | undefined {
	if (typeof v !== 'string') return undefined;
	const t = v.trim();
	return t === '' ? undefined : t;
}

/** Postal address fields in LEGAL_CONFIG.address, with the setup flag that supplies each. */
const ADDRESS_FIELDS = [
	{ key: 'streetAddress', flag: '--street', question: 'Street address' },
	{ key: 'postalCode', flag: '--postal-code', question: 'Postal code' },
	{ key: 'addressLocality', flag: '--city', question: 'City' },
	{ key: 'addressCountry', flag: '--country', question: 'Country code (two letters, such as US)' }
] as const;

type AddressFieldKey = (typeof ADDRESS_FIELDS)[number]['key'];
type AddressFields = Record<AddressFieldKey, string>;

interface SetupFlags {
	slug?: string;
	repo?: string;
	brand?: string;
	company?: string;
	operator?: string;
	address: Partial<AddressFields>;
	email?: string;
	docs?: DocsState;
	without: PathSetName[];
	archiveFiles?: string;
}

/**
 * Parsed on demand rather than at module load, so importing the pure helpers
 * below (see template-setup.test.ts) neither reads argv nor exits the process.
 */
function readFlags(): SetupFlags {
	let values: Record<string, unknown>;
	let tokens: NonNullable<ReturnType<typeof parseArgs>['tokens']>;
	try {
		// Unknown flags are likely typos and must fail before any file is written.
		({ values, tokens = [] } = parseArgs({
			args: process.argv.slice(2),
			options: {
				slug: { type: 'string' },
				repo: { type: 'string' },
				brand: { type: 'string' },
				company: { type: 'string' },
				operator: { type: 'string' },
				street: { type: 'string' },
				'postal-code': { type: 'string' },
				city: { type: 'string' },
				country: { type: 'string' },
				// Parsed only to reject it with the replacement flags instead of a generic error.
				address: { type: 'string' },
				email: { type: 'string' },
				'with-docs': { type: 'boolean', default: false },
				'without-docs': { type: 'boolean', default: false },
				without: { type: 'string', multiple: true },
				'without-tests': { type: 'boolean', default: false },
				'archive-files': { type: 'string' },
				help: { type: 'boolean', short: 'h', default: false }
			},
			strict: true,
			allowPositionals: false,
			tokens: true
		}));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`Error: ${message}\nRun bun run setup --help to see the supported flags.`);
		process.exit(1);
	}

	if (values.address !== undefined) {
		console.error(
			'Error: --address was replaced by --street, --postal-code, --city, and --country.\nRun bun run setup --help to see the supported flags.'
		);
		process.exit(1);
	}

	if (values['with-docs'] === true && values['without-docs'] === true) {
		console.error(
			'Error: --with-docs and --without-docs exclude each other.\nRun bun run setup --help to see the supported flags.'
		);
		process.exit(1);
	}

	let without: PathSetName[];
	try {
		without = omittedSets(tokens);
	} catch (error) {
		console.error(
			`Error: ${errorMessage(error)}\nRun bun run setup --help to see the supported flags.`
		);
		process.exit(1);
	}

	if (values['archive-files'] !== undefined && without.length === 0) {
		console.error(
			'Error: --archive-files works only with --without <set> or --without-tests.\nRun bun run setup --help to see the supported flags.'
		);
		process.exit(1);
	}

	if (values.help) {
		console.log(`Template Setup

Usage:
  bun run setup                                          (interactive)
  bun run setup --slug <s> --repo <owner/name> --brand <s> [--company <s>] [--operator <s>]
                [--street <s>] [--postal-code <s>] [--city <s>] [--country <CC>] [--email <user@domain.tld>]
                [--with-docs | --without-docs] [--without <set>]... [--without-tests] [--archive-files <file>]

Flags:
  --slug           Project slug for Worker and Docker names (1-63 lowercase letters, numbers, or inner hyphens)
  --repo           GitHub repo in owner/name format
  --brand          Brand display name
  --company        Company name (legal entity)
  --operator       Operator name (person or org running the service)
  --street         Street address, such as "123 Main Street, Suite 100"
  --postal-code    Postal code
  --city           City
  --country        Two uppercase letters, such as US or DE
  --email          Contact email in user@domain.tld form
  --with-docs      Publish the starter docs at /docs
  --without-docs   Publish no docs: /docs answers 404
  --without        Delete the files of a set that templateProfiles offers; repeatable (see below)
  --without-tests  Same as --without tests
  --archive-files  JSON list of the files create-saas-starter extracted (see below)
  -h, --help       Show this help

The address fields appear in the Impressum, the Contact page, and the email
footer as "street, postal-code city, country".

In non-interactive mode (piped stdin, CI), --slug, --repo, --brand are required
while they still hold their template values.
While site.ts still names the template repository, operator, address and email
without flags get placeholder values. After that, identity fields without flags
keep the current legal.ts values.
A legal.ts that still stores the address as one string needs all four address flags.
In interactive mode, missing flags are prompted with current values as defaults.
Unknown flags are rejected before any file is written.

--with-docs and --without-docs set the pages of the docs catalog, catalog.ts, to
the starter pages or to none. Without either flag, setup keeps catalog.ts as it
is; interactive mode asks while catalog.ts holds one of those two forms. Setup
refuses either flag before any write when catalog.ts holds any other content.

--without <set> deletes the files of that set, and --without tests the files of
the test suite. Setup accepts it only for a set in templateProfiles of
package.json, and only from
create-saas-starter while it stages a new project: outside a Git repository,
with the scaffold marker in phase setup, and with --archive-files <file>, a
JSON list of the paths the creator extracted. The list lies outside the project
directory; a relative path resolves against the working directory of setup.
Otherwise setup refuses before any write.`);
		process.exit(0);
	}

	return {
		slug: normalizeFlag(values.slug),
		repo: normalizeFlag(values.repo),
		brand: normalizeFlag(values.brand),
		company: normalizeFlag(values.company),
		operator: normalizeFlag(values.operator),
		address: Object.fromEntries(
			ADDRESS_FIELDS.flatMap(({ key, flag }) => {
				const value = normalizeFlag(values[flag.slice('--'.length)]);
				return value === undefined ? [] : [[key, value]];
			})
		),
		email: normalizeFlag(values.email),
		docs: values['with-docs'] === true ? 'on' : values['without-docs'] === true ? 'off' : undefined,
		without,
		archiveFiles: normalizeFlag(values['archive-files'])
	};
}

function omittedSets(tokens: NonNullable<ReturnType<typeof parseArgs>['tokens']>): PathSetName[] {
	const sets: PathSetName[] = [];
	for (const token of tokens) {
		if (token.kind !== 'option') continue;
		if (token.name !== 'without' && token.name !== 'without-tests') continue;
		const name = token.name === 'without-tests' ? 'tests' : (token.value ?? '').trim();
		if (!isPathSetName(name)) {
			throw new Error(
				`--without ${JSON.stringify(name)} names no set of this template. Its sets are ${Object.keys(pathSets).join(', ')}.`
			);
		}
		if (sets.includes(name)) {
			throw new Error(
				name === 'tests'
					? '--without tests may only be provided once, and --without-tests means --without tests.'
					: `--without ${name} may only be provided once.`
			);
		}
		sets.push(name);
	}
	return sets;
}

const interactive = !!process.stdin.isTTY;
let rl: Interface | undefined;
function ensureReadline(): Interface {
	if (!rl) {
		rl = createInterface({ input: process.stdin, output: process.stdout });
		// Treat Ctrl-C like EOF so the process does not retain an open interface.
		rl.on('SIGINT', () => rl?.close());
	}
	return rl;
}

/** Exits cleanly before mutation and closes any interactive input. */
function fail(message: string): never {
	console.error(`Error: ${message}`);
	rl?.close();
	process.exit(1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface CanonicalFile {
	rel: string;
	path: string;
	parent: string;
	bytes: Buffer;
	source: string;
	mode: number;
}

interface StagedFile {
	file: CanonicalFile;
	directory: string;
	path: string;
}

const REAL_ROOT = realpathSync(ROOT);

function isWithin(root: string, path: string): boolean {
	const fromRoot = relative(root, path);
	return (
		fromRoot === '' ||
		(!isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`))
	);
}

function isWithinRepository(path: string): boolean {
	return isWithin(REAL_ROOT, path);
}

function inspectCanonicalFile(rel: string): CanonicalFile {
	const path = join(ROOT, rel);
	const parent = realpathSync(dirname(path));
	if (!isWithinRepository(parent)) {
		throw new Error(`Refusing ${rel}: real parent is outside the repository root`);
	}
	try {
		accessSync(parent, constants.W_OK);
	} catch {
		throw new Error(`Cannot write parent directory for ${rel}; check directory permissions`);
	}

	const stat = lstatSync(path);
	if (!stat.isFile()) throw new Error(`Refusing ${rel}: canonical target must be a regular file`);
	if (stat.nlink !== 1) {
		throw new Error(`Refusing ${rel}: canonical target must have link count 1, got ${stat.nlink}`);
	}
	try {
		accessSync(path, constants.W_OK);
	} catch {
		throw new Error(`Cannot write ${rel}; check file permissions`);
	}
	const bytes = readFileSync(path);
	return { rel, path, parent, bytes, source: bytes.toString('utf-8'), mode: stat.mode & 0o7777 };
}

function inspectOptionalCanonicalFile(rel: string): CanonicalFile | undefined {
	try {
		return inspectCanonicalFile(rel);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw error;
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const MANIFEST = 'package.json';
const UPSTREAM_SYNC_MARKER = '.upstream-sync.json';
const SCAFFOLD_MARKER = '.saas-starter-scaffold.json';

/** The tree of one `templateSetupVersion`: every path setup writes or names in its summary. */
export interface SetupLayout {
	readonly tree: Tree;
	/** The `workspaces` entries the root manifest may hold. */
	readonly workspacePattern: RegExp;
	readonly files: {
		readonly manifest: typeof MANIFEST;
		readonly lock: string;
		readonly readme: string;
		readonly worker: string;
		readonly site: string;
		readonly legal: string;
		readonly legalDates: string;
		readonly webManifest: string;
		readonly appHtml: string;
		readonly docsCatalog: string;
		readonly syncMarker: typeof UPSTREAM_SYNC_MARKER;
	};
	readonly creator: {
		readonly workflow: string;
		readonly releaseWorkflow: string;
		readonly package: string;
		readonly rootTests: readonly string[];
	};
	readonly guidance: {
		readonly logo: string;
		readonly catalogs: string;
		readonly legalCopy: string;
		readonly llms: string;
		readonly supportInstructions: string;
	};
}

const ROOT_FILES = {
	manifest: MANIFEST,
	lock: 'bun.lock',
	readme: 'README.md',
	syncMarker: UPSTREAM_SYNC_MARKER
} as const;

const CREATOR = {
	workflow: '.github/workflows/create-saas-starter.yml',
	releaseWorkflow: '.github/workflows/release-pr-create-saas-starter.yml',
	package: 'packages/create-saas-starter',
	rootTests: [
		'scripts/create-saas-starter-layout.test.ts',
		'scripts/create-saas-starter-marker-format.test.ts',
		'scripts/create-saas-starter-release-gate.test.ts',
		'scripts/create-saas-starter-workflows.test.ts',
		'scripts/create-saas-starter.integration.test.ts',
		'scripts/template-setup.integration.test.ts'
	]
} as const;

const LITERAL_WORKSPACE = /^[\w.-]+(?:\/[\w.-]+)*$/;

const WORKSPACE_LAYOUT = {
	tree: {
		layout: 'workspace',
		workspaces: [
			'apps/web/',
			'packages/backend/',
			'packages/ui/',
			'packages/emails/',
			'packages/product-config/',
			'packages/tooling/',
			'packages/eslint-plugin/',
			'packages/create-saas-starter/'
		]
	},
	workspacePattern: /^[\w.-]+(?:\/[\w.-]+)*(?:\/\*)?$/,
	files: {
		...ROOT_FILES,
		worker: 'apps/web/wrangler.toml',
		site: 'packages/product-config/src/config/site.ts',
		legal: 'packages/product-config/src/config/legal.ts',
		legalDates: 'apps/web/src/lib/content/legal-content-dates.ts',
		webManifest: 'apps/web/static/manifest.webmanifest',
		appHtml: 'apps/web/src/app.html',
		docsCatalog: 'apps/web/src/lib/docs/catalog.ts'
	},
	creator: CREATOR,
	guidance: {
		logo: 'apps/web/static/logo.svg',
		catalogs: 'packages/product-config/src/i18n/*.json',
		legalCopy: 'apps/web/src/lib/content/legal/*.md',
		llms: 'apps/web/src/lib/content/llms.txt',
		supportInstructions: 'packages/backend/confect/support/instructions.txt'
	}
} as const satisfies SetupLayout;

export const SETUP_LAYOUTS = {
	2: {
		tree: { layout: 'flat' },
		workspacePattern: LITERAL_WORKSPACE,
		files: {
			...ROOT_FILES,
			worker: 'wrangler.toml',
			site: 'src/lib/config/site.ts',
			legal: 'src/lib/config/legal.ts',
			legalDates: 'src/lib/content/legal-content-dates.ts',
			webManifest: 'static/manifest.webmanifest',
			appHtml: 'src/app.html',
			docsCatalog: 'src/lib/docs/catalog.ts'
		},
		creator: CREATOR,
		guidance: {
			logo: 'static/logo.svg',
			catalogs: 'src/i18n/*.json',
			legalCopy: 'src/lib/content/legal/*.md',
			llms: 'src/lib/content/llms.txt',
			supportInstructions: 'src/lib/confect/support/instructions.txt'
		}
	},
	3: WORKSPACE_LAYOUT,
	4: {
		...WORKSPACE_LAYOUT,
		files: { ...WORKSPACE_LAYOUT.files, worker: 'infra/product.ts' }
	}
} as const satisfies Record<number, SetupLayout>;

export type TemplateSetupVersion = keyof typeof SETUP_LAYOUTS;

function isTemplateSetupVersion(value: unknown): value is TemplateSetupVersion {
	return typeof value === 'number' && Object.hasOwn(SETUP_LAYOUTS, value);
}

/** The layout the manifest's `templateSetupVersion` names; any other version throws. */
export function setupLayoutOf(manifest: unknown): SetupLayout {
	const version =
		manifest && typeof manifest === 'object' && !Array.isArray(manifest)
			? (manifest as Record<string, unknown>).templateSetupVersion
			: undefined;
	if (!isTemplateSetupVersion(version)) {
		throw new Error(
			`${MANIFEST} declares templateSetupVersion ${JSON.stringify(version)}, and this setup reads only ${Object.keys(SETUP_LAYOUTS).join(', ')}`
		);
	}
	return SETUP_LAYOUTS[version];
}

export const DOCS_CATALOG_SOURCES = {
	on: `import { STARTER_PAGES } from './starter-pages';
import type { DocsCatalog } from './types';

export const docsCatalog: DocsCatalog = {
	pages: STARTER_PAGES
};
`,
	off: `import type { DocsCatalog } from './types';

export const docsCatalog: DocsCatalog = {
	pages: []
};
`
} as const;

export type DocsState = keyof typeof DOCS_CATALOG_SOURCES;

export function docsCatalogState(source: string): DocsState | 'custom' {
	if (source === DOCS_CATALOG_SOURCES.on) return 'on';
	if (source === DOCS_CATALOG_SOURCES.off) return 'off';
	return 'custom';
}

function inspectRemovalTarget(rel: string, kind: 'file' | 'directory'): boolean {
	let parent = REAL_ROOT;
	const segments = rel.split('/');
	for (const segment of segments.slice(0, -1)) {
		const candidate = join(parent, segment);
		let stat: ReturnType<typeof lstatSync>;
		try {
			stat = lstatSync(candidate);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
			throw error;
		}
		if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(candidate) !== candidate) {
			throw new Error(`Refusing ${rel}: redirected or invalid parent ${candidate}`);
		}
		parent = candidate;
	}
	const target = join(parent, segments.at(-1)!);
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(target);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
		throw error;
	}
	if (
		stat.isSymbolicLink() ||
		(kind === 'file' ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) ||
		realpathSync(target) !== target
	) {
		throw new Error(`Refusing ${rel}: redirected or invalid ${kind} target`);
	}
	return true;
}

/** Root scripts that exist only for the maintainer CLI; setup removes them with the child. */
export const MAINTAINER_CLI_SCRIPTS = [
	'install:cli',
	'check:cli',
	'test:cli',
	'build:cli',
	'test:cli:packed'
] as const;

/**
 * Script names may contain `:` and `-`, so an owned name counts only as a complete token between
 * whitespace or shell operators, matched after dropping quote characters and backslash escapes.
 * That covers `bun run name`, quoted or split-quoted names such as `test:"cli"`, escaped names, and
 * any runner spelling without parsing shell syntax; any other standalone word fails closed.
 * A value after `=` (URL queries, environment assignments) is data, not a script operand. The one
 * exemption is a command segment that only prints a label with `echo` or `printf`; it still counts
 * when its output is piped, redirected, or substituted, because that output could become an operand.
 * The creator directory counts only when its final path component ends at a separator,
 * whitespace, shell operator, or the end of the command, matched after dropping quote characters
 * so shell concatenation such as `packages/"create-saas-starter"` resolves while backslash
 * separators stay intact.
 */
const MAINTAINER_CLI_REFERENCE = {
	script:
		/(?<![^\s;&|()<>])(?:install:cli|check:cli|test:cli|build:cli|test:cli:packed)(?![^\s;&|()<>=])/,
	segment: /([^;&|()\n]*)(\|\||&&|[;&|()\n]|$)/g,
	printer: /^\s*(?:\w+=\S*\s+)*(?:(?:builtin|command)\s+)?(?:echo|printf)(?:\s|$)/,
	substitution: /\$\(|[<>]\(|`/,
	path: /(?<![\w.-])packages[\\/]create-saas-starter(?=$|[\\/\s;&|()<>])/,
	filter: /(?<![^\s;&|()<>])(?:--filter|-F)(?:=|\s+)create-saas-starter(?![^\s;&|()<>])/
};

function printsLabelOnly(segment: string, separator: string, substituted: boolean): boolean {
	return (
		!substituted &&
		separator !== '|' &&
		!/[<>]/.test(segment) &&
		MAINTAINER_CLI_REFERENCE.printer.test(segment)
	);
}

/** Shared with static-checks.ts, which classifies completed projects by the same rule. */
export function referencesMaintainerCli(command: string): boolean {
	const concatenated = command.replace(/["'`]/g, '');
	const unescaped = command.replace(/\\([\s\S])/g, '$1').replace(/["'`]/g, '');
	const substituted = MAINTAINER_CLI_REFERENCE.substitution.test(command);
	const script = [...unescaped.matchAll(MAINTAINER_CLI_REFERENCE.segment)].some(
		([, segment, separator]) =>
			!printsLabelOnly(segment!, separator!, substituted) &&
			(MAINTAINER_CLI_REFERENCE.script.test(segment!) ||
				MAINTAINER_CLI_REFERENCE.filter.test(segment!))
	);
	return script || MAINTAINER_CLI_REFERENCE.path.test(concatenated);
}

/**
 * Setup removes the creator package, so no root workspace may name it. A version 2 lockfile is
 * installed frozen, so a glob such as `packages/*` would leave it listing a removed workspace; a
 * workspace project reconciles its lockfile after setup, and its patterns need no edit.
 */
function assertWorkspacesOutsideCreator(workspaces: unknown, layout: SetupLayout): void {
	const creator = layout.creator.package;
	if (!Array.isArray(workspaces)) {
		throw new Error('Invalid package.json: workspaces must be an array of paths');
	}
	for (const workspace of workspaces) {
		if (
			typeof workspace !== 'string' ||
			!layout.workspacePattern.test(workspace) ||
			workspace.split('/').some((segment) => segment === '.' || segment === '..') ||
			workspace === creator ||
			workspace.startsWith(`${creator}/`)
		) {
			throw new Error(
				`Invalid package.json: workspace ${JSON.stringify(workspace)} must match ${layout.workspacePattern} and lie outside ${creator}`
			);
		}
	}
}

export function removeMaintainerCliScripts(
	value: unknown,
	layout: SetupLayout
): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('Invalid package.json: expected a manifest object');
	}
	const manifest = value as Record<string, unknown>;
	if (Object.hasOwn(manifest, 'workspaces')) {
		assertWorkspacesOutsideCreator(manifest.workspaces, layout);
	}
	const original = manifest.scripts;
	if (!original || typeof original !== 'object' || Array.isArray(original)) {
		throw new Error('Invalid package.json: expected a scripts object');
	}
	const scripts = original as Record<string, unknown>;
	if (Object.values(scripts).some((command) => typeof command !== 'string')) {
		throw new Error('Invalid package.json: scripts must contain strings');
	}
	const names = MAINTAINER_CLI_SCRIPTS;
	const present = names.filter((name) => Object.hasOwn(scripts, name));
	if (present.length !== 0 && present.length !== names.length) {
		throw new Error('Invalid package.json: maintainer CLI scripts have drifted');
	}
	const postinstall = scripts.postinstall;
	const test = scripts.test;
	if (typeof postinstall !== 'string' || typeof test !== 'string') {
		throw new Error('Invalid package.json: postinstall and test must be strings');
	}
	const installPrefix = 'bun run install:cli && ';
	const testSegment = ' && bun run test:cli && ';
	if (present.length === names.length) {
		if (!postinstall.startsWith(installPrefix) || test.split(testSegment).length !== 2) {
			throw new Error('Invalid package.json: maintainer CLI invocation has drifted');
		}
	} else if (postinstall.includes(installPrefix) || test.includes(testSegment)) {
		throw new Error('Invalid package.json: maintainer CLI invocation has drifted');
	}
	const nextScripts = { ...scripts };
	for (const name of names) delete nextScripts[name];
	if (present.length) {
		nextScripts.postinstall = postinstall.slice(installPrefix.length);
		nextScripts.test = test.replace(testSegment, ' && ');
	}
	if (Object.values(nextScripts).some((command) => referencesMaintainerCli(command as string))) {
		throw new Error('Invalid package.json: unexpected maintainer CLI reference');
	}
	return { ...manifest, scripts: nextScripts };
}

function removeMaintainerCliFiles({ creator }: SetupLayout): void {
	for (const file of [creator.workflow, creator.releaseWorkflow, ...creator.rootTests]) {
		if (inspectRemovalTarget(file, 'file')) unlinkSync(join(ROOT, file));
	}
	if (inspectRemovalTarget(creator.package, 'directory')) {
		rmSync(join(ROOT, creator.package), { recursive: true });
	}
}

const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

function gitAtRoot(args: string[]): string | undefined {
	const env = { ...process.env };
	for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) {
		delete env[key];
	}
	const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf-8', env });
	return result.status === 0 ? result.stdout.trim() : undefined;
}

function isGitTopLevel(): boolean {
	const toplevel = gitAtRoot(['rev-parse', '--show-toplevel']);
	return !!toplevel && realpathSync(toplevel) === REAL_ROOT;
}

/**
 * The upstream commit this project was created from, when setup can know it exactly:
 * the CLI scaffold sha, or HEAD of a clone or fork while HEAD still sits on an
 * `upstream` ref. A later fast-forward sync hides this point from Git, so it has to
 * be recorded now. A template copy's bootstrap commit is not an upstream commit;
 * its exact tree match stays findable, so nothing is recorded there.
 */
async function creationForkPoint(): Promise<string | undefined> {
	const inGit = isGitTopLevel();
	let scaffold: Record<string, unknown> | undefined;
	if (inGit) {
		// Once Git has the marker, its first commit wins over a later edit, exactly as
		// the upstream-sync skill reads it. Loaded lazily: the CLI runs setup before
		// `git init`, from an archive this path is not a declared setup input of.
		const { readScaffoldMarker } =
			await import('../.agents/skills/upstream-sync/scripts/scaffold-marker');
		scaffold = readScaffoldMarker(ROOT)?.marker;
	} else {
		try {
			scaffold = JSON.parse(readFileSync(join(ROOT, SCAFFOLD_MARKER), 'utf-8'));
		} catch {
			// No readable scaffold marker: not a CLI project.
		}
	}
	if (
		scaffold?.source === TEMPLATE_REPOSITORY &&
		typeof scaffold.sha === 'string' &&
		FULL_COMMIT_SHA.test(scaffold.sha)
	) {
		return scaffold.sha;
	}
	if (!inGit) return undefined;
	const head = gitAtRoot(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
	if (!head) return undefined;
	const upstreamRefs = gitAtRoot([
		'for-each-ref',
		'--contains',
		head,
		'--format=%(refname)',
		'refs/remotes/upstream/'
	]);
	return upstreamRefs ? head : undefined;
}

/** Records the creation fork point once; an existing marker always wins. */
async function recordForkPoint(): Promise<void> {
	const path = join(ROOT, UPSTREAM_SYNC_MARKER);
	try {
		lstatSync(path);
		return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			console.error(`  skipped ${UPSTREAM_SYNC_MARKER}: ${errorMessage(error)}`);
			return;
		}
	}
	let forkPoint: string | undefined;
	try {
		forkPoint = await creationForkPoint();
	} catch (error) {
		console.error(`  skipped ${UPSTREAM_SYNC_MARKER}: ${errorMessage(error)}`);
		return;
	}
	if (!forkPoint) return;
	try {
		writeFileSync(path, JSON.stringify({ forkPoint }, null, '\t') + '\n', {
			encoding: 'utf-8',
			flag: 'wx'
		});
		console.log(`  recorded ${UPSTREAM_SYNC_MARKER} (forkPoint ${forkPoint.slice(0, 8)})`);
	} catch (error) {
		console.error(
			`  could not record ${UPSTREAM_SYNC_MARKER}: ${errorMessage(error)}\n` +
				`  Commit {"forkPoint": "${forkPoint}"} in it yourself before the first upstream sync.`
		);
	}
}

const LISTED_PATHS_SHOWN = 20;

type SyncMarker = Record<string, unknown> & { omitted?: PathSetName[] };

interface SetRemoval {
	sets: readonly PathSetName[];
	tree: Tree;
	files: string[];
	holder: string;
	manifest: string;
	workspaceManifests: Array<{ file: CanonicalFile; next: string }>;
	marker?: CanonicalFile;
	nextMarker: SyncMarker;
}

function setWords(sets: readonly PathSetName[]): string {
	const names = sets.map((set) => (set === 'tests' ? 'the test suite' : set));
	return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const STAGING_ONLY = '--without removes a set only while create-saas-starter stages a new project.';

function readArchiveList(file: string | undefined): string[] {
	if (file === undefined) {
		fail(
			'--without needs --archive-files, the list of the files create-saas-starter extracted. Setup deleted nothing.'
		);
	}
	let places: string[];
	let list: unknown;
	try {
		const given = resolve(file);
		places = [
			realpathSync.native(given),
			join(realpathSync.native(dirname(given)), basename(given))
		];
		list = JSON.parse(readFileSync(given, 'utf-8'));
	} catch (error) {
		fail(
			`--archive-files ${file} holds no readable JSON: ${errorMessage(error)}. Setup deleted nothing.`
		);
	}
	const root = realpathSync.native(ROOT);
	if (places.some((place) => isWithin(root, place))) {
		fail(
			`--archive-files ${file} lies inside the project. The list must be outside the project directory. Setup deleted nothing.`
		);
	}
	if (!Array.isArray(list) || !list.every((path) => typeof path === 'string')) {
		fail(`--archive-files ${file} holds no JSON array of strings. Setup deleted nothing.`);
	}
	try {
		return list.map(checkedPath);
	} catch (error) {
		fail(`--archive-files ${file}: ${errorMessage(error)}. Setup deleted nothing.`);
	}
}

function stagedSetFiles(
	archiveList: string | undefined,
	tree: Tree,
	sets: readonly PathSetName[]
): { files: string[]; holder: string } {
	if (lstatSync(join(ROOT, '.git'), { throwIfNoEntry: false }) || isGitTopLevel()) {
		fail(`${STAGING_ONLY} This directory is a Git repository, so setup deleted nothing.`);
	}
	const noScaffold = `${STAGING_ONLY} No scaffold marker in phase setup is here, so setup deleted nothing.`;
	let scaffold: Record<string, unknown> | undefined;
	try {
		scaffold = JSON.parse(readFileSync(join(ROOT, SCAFFOLD_MARKER), 'utf-8'));
	} catch {
		fail(noScaffold);
	}
	if (
		scaffold?.version !== 1 ||
		scaffold.state !== 'incomplete' ||
		scaffold.phase !== 'setup' ||
		scaffold.source !== TEMPLATE_REPOSITORY ||
		typeof scaffold.sha !== 'string' ||
		!FULL_COMMIT_SHA.test(scaffold.sha)
	) {
		fail(noScaffold);
	}
	const extracted = new Set(readArchiveList(archiveList));
	let files: string[];
	try {
		files = archiveFiles(ROOT).filter((path) => inPathSets(tree, path, sets));
	} catch (error) {
		fail(`${errorMessage(error)}. Setup deleted nothing.`);
	}
	const foreign = files.filter((path) => !extracted.has(path)).sort();
	if (foreign.length > 0) {
		const shown = foreign.slice(0, LISTED_PATHS_SHOWN).map((path) => `  ${path}`);
		const more = foreign.length - shown.length;
		fail(
			'--without deletes only files of the template archive. These files of the sets are not in ' +
				`the list from --archive-files, so setup deleted nothing:\n${shown.join('\n')}` +
				(more > 0 ? `\n  and ${more} more` : '')
		);
	}
	return { files, holder: scaffold.sha };
}

function readSyncMarker(): { file?: CanonicalFile; value?: SyncMarker } {
	if (lstatSync(join(ROOT, UPSTREAM_SYNC_MARKER), { throwIfNoEntry: false }) === undefined) {
		return {};
	}
	const file = inspectCanonicalFile(UPSTREAM_SYNC_MARKER);
	const value: unknown = JSON.parse(file.source);
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(`${UPSTREAM_SYNC_MARKER} must hold a JSON object`);
	}
	const { omitted } = value as Record<string, unknown>;
	if (omitted !== undefined && !isPathSetNameList(omitted)) {
		throw new Error(`${UPSTREAM_SYNC_MARKER} has an invalid omitted list`);
	}
	return { file, value: value as SyncMarker };
}

function markerOmitsTests(): boolean {
	try {
		return readSyncMarker().value?.omitted?.includes('tests') ?? false;
	} catch {
		return false;
	}
}

/**
 * Decides before the first write whether setup may delete the files of `sets`, and what it deletes:
 * each regular file that the rule matches and that the creator's list names with the spelling the
 * walk of the root finds below real directories. Setup does not check that such a file still has
 * the bytes the creator wrote, and it does not guard against another process that changes the
 * tree while it runs.
 */
async function planSetRemoval(
	packageFile: CanonicalFile,
	sets: readonly PathSetName[],
	archiveList: string | undefined,
	{ tree, creator }: SetupLayout
): Promise<SetRemoval> {
	const profiles: unknown = JSON.parse(packageFile.source).templateProfiles;
	for (const set of sets) {
		if (!isPathSetNameList(profiles) || !profiles.includes(set)) {
			fail(`--without ${set} needs "${set}" in templateProfiles of package.json`);
		}
	}
	const { files, holder } = stagedSetFiles(archiveList, tree, sets);
	let manifest: string;
	let workspaceManifests: SetRemoval['workspaceManifests'];
	try {
		manifest = reduceManifest(packageFile.source, sets, tree.layout === 'flat' ? undefined : '');
		workspaceManifests =
			tree.layout === 'flat'
				? []
				: tree.workspaces
						.filter((workspace) => workspace !== '' && workspace !== `${creator.package}/`)
						.map((workspace) => {
							const file = inspectCanonicalFile(`${workspace}package.json`);
							return { file, next: reduceManifest(file.source, sets, workspace) };
						})
						.filter(({ file, next }) => next !== file.source);
	} catch (error) {
		fail(`${errorMessage(error)}, so setup deleted nothing.`);
	}
	let marker: ReturnType<typeof readSyncMarker>;
	try {
		marker = readSyncMarker();
	} catch (error) {
		fail(errorMessage(error));
	}
	const omitted = [...new Set([...(marker.value?.omitted ?? []), ...sets])];
	if (marker.value) {
		return {
			sets,
			tree,
			files,
			holder,
			manifest,
			workspaceManifests,
			marker: marker.file,
			nextMarker: { ...marker.value, omitted }
		};
	}
	const forkPoint = await creationForkPoint().catch(() => undefined);
	return {
		sets,
		tree,
		files,
		holder,
		manifest,
		workspaceManifests,
		nextMarker: { ...(forkPoint && { forkPoint }), omitted }
	};
}

function deleteSetFiles(removal: SetRemoval): string[] {
	try {
		return deletePathSets(ROOT, removal.files, removal.sets, removal.tree);
	} catch (error) {
		if (!(error instanceof PathSetDeletionError)) throw error;
		if (error.deleted.length === 0) fail(`${error.message}, so setup deleted nothing.`);
		fail(
			`${error.message}\nSetup deleted ${error.deleted.length} files of ${setWords(removal.sets)} before it stopped. ` +
				'Run the same command again to finish.'
		);
	}
}

/** Merges `omitted` into the marker as setup's last write; every other field stays. */
function writeSyncMarker(removal: SetRemoval): void {
	const content = JSON.stringify(removal.nextMarker, null, '\t') + '\n';
	if (removal.marker) replaceAtomically(removal.marker, content);
	else writeFileSync(join(ROOT, UPSTREAM_SYNC_MARKER), content, { encoding: 'utf-8', flag: 'wx' });
	console.log(`  recorded ${UPSTREAM_SYNC_MARKER} (omitted ${setWords(removal.sets)})`);
}

function removeOwnedFile(path: string, errors: string[]): void {
	try {
		unlinkSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			errors.push(`${path}: ${errorMessage(error)}`);
		}
	}
}

function removeOwnedDirectory(path: string, errors: string[]): void {
	try {
		rmdirSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			errors.push(`${path}: ${errorMessage(error)}`);
		}
	}
}

/**
 * Canonical files stay wholly old or new for handled synchronous failures. Process
 * termination, ENOSPC, permission races, concurrent writers, network filesystems, and
 * preservation of owners, ACLs, xattrs, or birthtime remain outside this contract.
 */
function stageFile(file: CanonicalFile, content: string): StagedFile {
	const directory = mkdtempSync(join(file.parent, `.template-setup-${basename(file.path)}-`));
	const path = join(directory, basename(file.path));
	try {
		writeFileSync(path, content, { encoding: 'utf-8', flag: 'wx' });
		chmodSync(path, file.mode);
		return { file, directory, path };
	} catch (error) {
		const cleanupErrors: string[] = [];
		removeOwnedFile(path, cleanupErrors);
		removeOwnedDirectory(directory, cleanupErrors);
		if (cleanupErrors.length > 0) {
			throw new Error(
				`${errorMessage(error)}; staging cleanup failed: ${cleanupErrors.join('; ')}`,
				{ cause: error }
			);
		}
		throw error;
	}
}

function replaceAtomically(file: CanonicalFile, content: string): void {
	const staged = stageFile(file, content);
	try {
		renameSync(staged.path, file.path);
	} catch (error) {
		const cleanupErrors: string[] = [];
		removeOwnedFile(staged.path, cleanupErrors);
		removeOwnedDirectory(staged.directory, cleanupErrors);
		if (cleanupErrors.length > 0) {
			throw new Error(
				`${errorMessage(error)}; staging cleanup failed: ${cleanupErrors.join('; ')}`,
				{ cause: error }
			);
		}
		throw error;
	}

	const cleanupErrors: string[] = [];
	removeOwnedDirectory(staged.directory, cleanupErrors);
	if (cleanupErrors.length > 0) {
		throw new Error(
			`Replacement committed for ${file.rel}, but cleanup failed: ${cleanupErrors.join('; ')}`
		);
	}
}

function canonicalState(file: CanonicalFile): string {
	try {
		const bytes = readFileSync(file.path);
		return bytes.equals(file.bytes) ? 'original' : 'changed';
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
	}
}

function assertOriginalBytes(file: CanonicalFile): void {
	const current = readFileSync(file.path);
	if (!current.equals(file.bytes)) {
		throw new Error(`Refusing to replace ${file.rel}: canonical bytes changed after preflight`);
	}
}

type LegalPairState =
	'PREPARED' | 'CONFIG_BACKED_UP' | 'CONFIG_INSTALLED' | 'COMMITTED' | 'RESTORED';

function replaceLegalPair(
	config: CanonicalFile,
	configContent: string,
	dates: CanonicalFile,
	datesContent: string
): void {
	const stagedConfig = stageFile(config, configContent);
	let stagedDates: StagedFile;
	try {
		stagedDates = stageFile(dates, datesContent);
	} catch (error) {
		const cleanupErrors: string[] = [];
		removeOwnedFile(stagedConfig.path, cleanupErrors);
		removeOwnedDirectory(stagedConfig.directory, cleanupErrors);
		if (cleanupErrors.length > 0) {
			throw new Error(
				`${errorMessage(error)}; legal staging cleanup failed: ${cleanupErrors.join('; ')}`,
				{ cause: error }
			);
		}
		throw error;
	}

	const backupPath = join(stagedConfig.directory, `${basename(config.path)}.backup`);
	const recoveryPath = join(stagedConfig.directory, `${basename(config.path)}.recovery`);
	let state: LegalPairState = 'PREPARED';
	try {
		assertOriginalBytes(config);
		assertOriginalBytes(dates);
		renameSync(config.path, backupPath);
		state = 'CONFIG_BACKED_UP';
		renameSync(stagedConfig.path, config.path);
		state = 'CONFIG_INSTALLED';
		renameSync(stagedDates.path, dates.path);
		state = 'COMMITTED';
	} catch (error) {
		if (state === 'CONFIG_BACKED_UP') {
			try {
				renameSync(backupPath, config.path);
				state = 'RESTORED';
			} catch (restoreError) {
				throw new Error(
					`Recovery required after legal pair failure: state=${state}; backup=${backupPath}; ` +
						`recovery=${recoveryPath}; canonical config=${canonicalState(config)}; ` +
						`canonical dates=${canonicalState(dates)}; operation failed: ${errorMessage(error)}; ` +
						`restore failed: ${errorMessage(restoreError)}`,
					{ cause: restoreError }
				);
			}
		} else if (state === 'CONFIG_INSTALLED') {
			try {
				renameSync(config.path, recoveryPath);
				renameSync(backupPath, config.path);
				state = 'RESTORED';
			} catch (restoreError) {
				throw new Error(
					`Recovery required after legal pair failure: state=${state}; backup=${backupPath}; ` +
						`recovery=${recoveryPath}; canonical config=${canonicalState(config)}; ` +
						`canonical dates=${canonicalState(dates)}; operation failed: ${errorMessage(error)}; ` +
						`restore failed: ${errorMessage(restoreError)}`,
					{ cause: restoreError }
				);
			}
		}

		const cleanupErrors: string[] = [];
		removeOwnedFile(stagedConfig.path, cleanupErrors);
		removeOwnedFile(recoveryPath, cleanupErrors);
		removeOwnedFile(stagedDates.path, cleanupErrors);
		removeOwnedDirectory(stagedConfig.directory, cleanupErrors);
		removeOwnedDirectory(stagedDates.directory, cleanupErrors);
		if (cleanupErrors.length > 0) {
			throw new Error(
				`${errorMessage(error)}; legal pair state=${state}; cleanup failed: ${cleanupErrors.join('; ')}`,
				{ cause: error }
			);
		}
		throw error;
	}

	const cleanupErrors: string[] = [];
	removeOwnedFile(backupPath, cleanupErrors);
	removeOwnedFile(stagedConfig.path, cleanupErrors);
	removeOwnedFile(stagedDates.path, cleanupErrors);
	removeOwnedDirectory(stagedConfig.directory, cleanupErrors);
	removeOwnedDirectory(stagedDates.directory, cleanupErrors);
	if (cleanupErrors.length > 0) {
		throw new Error(
			`Legal pair state=${state}; commit completed, but cleanup failed: ${cleanupErrors.join('; ')}`
		);
	}
}

/** Prompts once and returns undefined when stdin closes through EOF, Ctrl-D, or Ctrl-C. */
function prompt(question: string, fallback: string): Promise<string | undefined> {
	const iface = ensureReadline();
	return new Promise((resolve) => {
		let answered = false;
		const onClose = () => {
			if (!answered) resolve(undefined);
		};
		iface.once('close', onClose);
		iface.question(`${question}${fallback === '' ? '' : ` [${fallback}]`}: `, (answer) => {
			answered = true;
			iface.off('close', onClose);
			resolve(answer.trim() || fallback);
		});
	});
}

/** Returns a validation message for an unusable value. */
export type Validator = (value: string) => string | undefined;

/** Repeats a prompt until it validates, or returns undefined when input closes. */
export async function askUntilValid(
	ask: (question: string, fallback: string) => Promise<string | undefined>,
	question: string,
	fallback: string,
	validate: Validator | undefined,
	report: (problem: string) => void
): Promise<string | undefined> {
	for (;;) {
		const answer = await ask(question, fallback);
		if (answer === undefined) return undefined;
		const problem = validate?.(answer);
		if (!problem) return answer;
		report(problem);
	}
}

async function resolveValue(
	flag: string | undefined,
	question: string,
	fallback: string,
	validate?: Validator
): Promise<string> {
	if (flag !== undefined) {
		const problem = validate?.(flag);
		if (problem) fail(problem);
		return flag;
	}
	if (!interactive) {
		const problem = validate?.(fallback);
		if (problem) fail(problem);
		return fallback;
	}
	const answer = await askUntilValid(prompt, question, fallback, validate, (problem) =>
		console.error(`  ${problem}`)
	);
	if (answer === undefined) fail('setup aborted, no input available on stdin');
	return answer;
}

async function resolveDocs(
	flag: DocsState | undefined,
	current: DocsState | 'custom'
): Promise<DocsState | 'custom'> {
	if (flag !== undefined) return flag;
	if (!interactive || current === 'custom') return current;
	const answer = await askUntilValid(
		prompt,
		'Publish the starter docs at /docs? (y/n)',
		current === 'on' ? 'y' : 'n',
		(value) => (/^(?:y|yes|n|no)$/i.test(value) ? undefined : 'answer y or n'),
		(problem) => console.error(`  ${problem}`)
	);
	if (answer === undefined) fail('setup aborted, no input available on stdin');
	return /^y/i.test(answer) ? 'on' : 'off';
}

function titleCase(slug: string): string {
	return slug
		.split('-')
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(' ');
}

/**
 * Deliberately narrow subset for existing unencoded mailto consumers. Plus signs,
 * apostrophes, and Unicode letters remain valid; URI separators and local parts that
 * require encoding are rejected. This is not full RFC or deliverability validation.
 */
const EMAIL_LOCAL_PART = /^[\p{L}\p{N}\p{M}._+'-]+$/u;

/** Splits and validates the address without normalizing accepted source parts. */
export function parseContactEmail(
	value: string
): { user: string; domain: string; tld: string } | undefined {
	const at = value.indexOf('@');
	if (at <= 0 || at !== value.lastIndexOf('@')) return undefined;

	const user = value.slice(0, at);
	const userBytes = new TextEncoder().encode(user).byteLength;
	const domainName = value.slice(at + 1);
	if (
		userBytes > 64 ||
		!EMAIL_LOCAL_PART.test(user) ||
		user.startsWith('.') ||
		user.endsWith('.') ||
		user.includes('..')
	) {
		return undefined;
	}

	const labels = domainName.split('.');
	if (labels.length < 2 || labels.some((label) => label === '')) return undefined;
	const asciiLabels: string[] = [];
	for (const label of labels) {
		const ascii = domainToASCII(label);
		if (
			ascii === '' ||
			ascii.length > 63 ||
			!/^[A-Za-z0-9-]+$/.test(ascii) ||
			ascii.startsWith('-') ||
			ascii.endsWith('-')
		) {
			return undefined;
		}
		asciiLabels.push(ascii);
	}
	const asciiDomain = asciiLabels.join('.');
	if (asciiDomain.length > 253 || userBytes + 1 + asciiDomain.length > 254) return undefined;

	return { user, domain: labels[0]!, tld: labels.slice(1).join('.') };
}

/**
 * Brand and operator values enter Privacy and Terms paragraphs as raw text. A line
 * break would split the paragraph and can create another heading. Address fields are
 * joined into one line, so they stay single-line too.
 */
function singleLineValidator(label: string): Validator {
	return (value) => (/[\r\n]/.test(value) ? `${label} must be a single line` : undefined);
}

/** Validates one address field; the country is a syntax check, not ISO 3166-1 membership. */
export function validateAddressField(key: AddressFieldKey, value: string): string | undefined {
	const { flag } = ADDRESS_FIELDS.find((field) => field.key === key)!;
	const label = flag.slice('--'.length);
	if (value.trim() === '') return `${label} must not be empty`;
	if (key === 'addressCountry' && !/^[A-Z]{2}$/.test(value)) {
		return `country must be two uppercase letters, such as US or DE, got: ${value}`;
	}
	return singleLineValidator(label)(value);
}

/**
 * The address LEGAL_CONFIG stores today: four string fields plus any fork-owned keys,
 * kept in `object` so a rewrite preserves them, or the single string setup wrote before.
 */
export type LegalAddressState =
	| { kind: 'fields'; fields: AddressFields; object: Record<string, unknown> }
	| { kind: 'legacy'; text: string };

/** Classifies LEGAL_CONFIG.address and rejects any other shape before setup writes. */
export function readLegalAddress(config: Record<string, unknown>): LegalAddressState {
	const address = config.address;
	if (typeof address === 'string') return { kind: 'legacy', text: address };
	if (address !== null && typeof address === 'object' && !Array.isArray(address)) {
		const object = address as Record<string, unknown>;
		const fields: Partial<AddressFields> = {};
		for (const { key } of ADDRESS_FIELDS) {
			const value = object[key];
			if (typeof value === 'string') fields[key] = value;
		}
		if (ADDRESS_FIELDS.every(({ key }) => fields[key] !== undefined)) {
			return { kind: 'fields', fields: fields as AddressFields, object };
		}
	}
	throw new Error(
		`Unsupported LEGAL_CONFIG.address: expected an object with string ${ADDRESS_FIELDS.map(({ key }) => key).join(', ')}`
	);
}

// ---------------------------------------------------------------------------
// Safe serialization
// ---------------------------------------------------------------------------

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Emits a TypeScript string literal. JSON.stringify escapes backslashes, control
 * characters, and line breaks before matching Prettier's quote preference for this file.
 */
export function tsStringLiteral(value: string): string {
	const singleQuotes = value.split("'").length - 1;
	const doubleQuotes = value.split('"').length - 1;
	const quote = singleQuotes > doubleQuotes ? '"' : "'";
	const escaped = JSON.stringify(value)
		.slice(1, -1)
		.split('\\"')
		.join('"')
		.split(quote)
		.join(`\\${quote}`);
	return `${quote}${escaped}${quote}`;
}

function tsKey(key: string): string {
	return IDENTIFIER.test(key) ? key : tsStringLiteral(key);
}

/** Serializes supported values as a TypeScript object while preserving fork-owned keys. */
export function serializeConfigValue(value: unknown, indent: string): string {
	if (typeof value === 'string') return tsStringLiteral(value);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
		if (Object.getPrototypeOf(value) !== Object.prototype || Object.hasOwn(value, '__proto__')) {
			throw new Error('Unsupported LEGAL_CONFIG object type or __proto__ data property');
		}
		const entries = Object.entries(value as Record<string, unknown>);
		if (entries.length === 0) return '{}';
		const inner = `${indent}\t`;
		const body = entries
			.map(([key, item]) => `${inner}${tsKey(key)}: ${serializeConfigValue(item, inner)}`)
			.join(',\n');
		return `{\n${body}\n${indent}}`;
	}
	throw new Error(`Unsupported LEGAL_CONFIG value of type ${typeof value}`);
}

function maskTypeScriptTopLevelCode(source: string): string {
	const masked = source.split('');
	const mask = (index: number): void => {
		if (source[index] !== '\n' && source[index] !== '\r') masked[index] = ' ';
	};

	function consumeQuoted(index: number, quote: "'" | '"'): number {
		mask(index++);
		while (index < source.length) {
			if (source[index] === '\\') {
				mask(index++);
				if (index >= source.length) break;
				mask(index++);
				continue;
			}
			if (source[index] === quote) {
				mask(index++);
				return index;
			}
			if (source[index] === '\n' || source[index] === '\r') {
				throw new Error('Unsupported unterminated string in src/lib/config/legal.ts');
			}
			mask(index++);
		}
		throw new Error('Unsupported unterminated string in src/lib/config/legal.ts');
	}

	function consumeLineComment(index: number): number {
		mask(index++);
		mask(index++);
		while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
			mask(index++);
		}
		return index;
	}

	function consumeBlockComment(index: number): number {
		mask(index++);
		mask(index++);
		while (index < source.length) {
			if (source[index] === '*' && source[index + 1] === '/') {
				mask(index++);
				mask(index++);
				return index;
			}
			mask(index++);
		}
		throw new Error('Unsupported unterminated block comment in src/lib/config/legal.ts');
	}

	function consumeTemplateInterpolation(index: number): number {
		let depth = 1;
		while (index < source.length) {
			const char = source[index];
			const next = source[index + 1];
			if (char === "'" || char === '"') {
				index = consumeQuoted(index, char);
				continue;
			}
			if (char === '`') {
				index = consumeTemplate(index);
				continue;
			}
			if (char === '/' && next === '/') {
				index = consumeLineComment(index);
				continue;
			}
			if (char === '/' && next === '*') {
				index = consumeBlockComment(index);
				continue;
			}
			if (char === '/') {
				throw new Error('Unsupported slash syntax in template interpolation in legal.ts');
			}
			if (char === '{') depth += 1;
			if (char === '}') {
				depth -= 1;
				mask(index++);
				if (depth === 0) return index;
				continue;
			}
			mask(index++);
		}
		throw new Error('Unsupported unterminated template interpolation in legal.ts');
	}

	function consumeTemplate(index: number): number {
		mask(index++);
		while (index < source.length) {
			if (source[index] === '\\') {
				mask(index++);
				if (index >= source.length) break;
				mask(index++);
				continue;
			}
			if (source[index] === '`') {
				mask(index++);
				return index;
			}
			if (source[index] === '$' && source[index + 1] === '{') {
				mask(index++);
				mask(index++);
				index = consumeTemplateInterpolation(index);
				continue;
			}
			mask(index++);
		}
		throw new Error('Unsupported unterminated template in src/lib/config/legal.ts');
	}

	let index = 0;
	while (index < source.length) {
		const char = source[index];
		const next = source[index + 1];
		if (char === "'" || char === '"') {
			index = consumeQuoted(index, char);
			continue;
		}
		if (char === '`') {
			index = consumeTemplate(index);
			continue;
		}
		if (char === '/' && next === '/') {
			index = consumeLineComment(index);
			continue;
		}
		if (char === '/' && next === '*') {
			index = consumeBlockComment(index);
			continue;
		}
		if (char === '/') {
			throw new Error('Unsupported slash syntax in src/lib/config/legal.ts');
		}
		index += 1;
	}
	return masked.join('');
}

interface LegalConfigSourceMatch {
	start: number;
	end: number;
}

function findLegalConfigSource(source: string): LegalConfigSourceMatch {
	const masked = maskTypeScriptTopLevelCode(source);
	const topLevel = new Set<number>();
	let braceDepth = 0;
	let bracketDepth = 0;
	let parenthesisDepth = 0;
	for (let index = 0; index < masked.length; index += 1) {
		if (braceDepth === 0 && bracketDepth === 0 && parenthesisDepth === 0) topLevel.add(index);
		if (masked[index] === '{') braceDepth += 1;
		else if (masked[index] === '}') braceDepth -= 1;
		else if (masked[index] === '[') bracketDepth += 1;
		else if (masked[index] === ']') bracketDepth -= 1;
		else if (masked[index] === '(') parenthesisDepth += 1;
		else if (masked[index] === ')') parenthesisDepth -= 1;
		if (braceDepth < 0 || bracketDepth < 0 || parenthesisDepth < 0) {
			throw new Error('Unsupported unbalanced syntax in src/lib/config/legal.ts');
		}
	}
	if (braceDepth !== 0 || bracketDepth !== 0 || parenthesisDepth !== 0) {
		throw new Error('Unsupported unbalanced syntax in src/lib/config/legal.ts');
	}

	const declarations = [...masked.matchAll(/\bexport\s+const\s+LEGAL_CONFIG\b/g)].filter(
		(match) => match.index !== undefined && topLevel.has(match.index)
	);
	if (declarations.length !== 1) {
		throw new Error(
			`Expected exactly one LEGAL_CONFIG export in src/lib/config/legal.ts, found ${declarations.length}`
		);
	}

	const declaration = declarations[0]!;
	let cursor = declaration.index + declaration[0].length;
	while (/\s/.test(masked[cursor] ?? '')) cursor += 1;
	if (masked[cursor++] !== '=') {
		throw new Error('LEGAL_CONFIG must use a direct object initializer followed by as const;');
	}
	while (/\s/.test(masked[cursor] ?? '')) cursor += 1;
	if (masked[cursor] !== '{') {
		throw new Error('LEGAL_CONFIG must use a direct object initializer followed by as const;');
	}

	let objectDepth = 1;
	let close = cursor + 1;
	for (; close < masked.length; close += 1) {
		if (masked[close] === '{') objectDepth += 1;
		if (masked[close] === '}') {
			objectDepth -= 1;
			if (objectDepth === 0) break;
		}
	}
	if (objectDepth !== 0) throw new Error('Could not find the end of LEGAL_CONFIG');

	const suffix = /^\s+as\s+const\s*;/.exec(masked.slice(close + 1));
	if (!suffix) {
		throw new Error('LEGAL_CONFIG must use a direct object initializer followed by as const;');
	}
	return { start: declaration.index, end: close + 1 + suffix[0].length };
}

/** Replaces the one supported top-level LEGAL_CONFIG initializer. */
export function replaceLegalConfigSource(source: string, config: Record<string, unknown>): string {
	const match = findLegalConfigSource(source);
	const block = `export const LEGAL_CONFIG = ${serializeConfigValue(config, '')} as const;`;
	return source.slice(0, match.start) + block + source.slice(match.end);
}

// ---------------------------------------------------------------------------
// Detect current values (for re-run defaults)
// ---------------------------------------------------------------------------

function currentSlug(source: string): string {
	const pkg = JSON.parse(source);
	return pkg.name ?? TEMPLATE_SLUG;
}

function currentRepo(source: string): string {
	return findGithubSlugProperty(source).value;
}

/** Reads legal defaults from the real module and validates the supported data shape. */
async function readLegalConfig(file: CanonicalFile): Promise<Record<string, unknown>> {
	const imported = (await import(pathToFileURL(file.path).href)) as {
		LEGAL_CONFIG?: unknown;
		formatPostalAddress?: unknown;
	};
	assertOriginalBytes(file);
	const config = imported.LEGAL_CONFIG;
	if (config === null || typeof config !== 'object' || Array.isArray(config)) {
		throw new Error(`Could not read LEGAL_CONFIG from ${file.rel}`);
	}
	// Setup rewrites only the initializer, so a module from before structured addresses stays incomplete.
	if (typeof imported.formatPostalAddress !== 'function') {
		throw new Error(
			`${file.rel} does not export formatPostalAddress. Copy LegalPostalAddress and formatPostalAddress from the template legal.ts, then rerun setup.`
		);
	}
	// Validate before structuredClone can normalize class instances or null-prototype objects.
	serializeConfigValue(config, '');
	// The rewrite needs the direct initializer; report another source shape before reading fields.
	findLegalConfigSource(file.source);
	return structuredClone(config) as Record<string, unknown>;
}

function readString(source: Record<string, unknown>, key: string): string {
	const value = source[key];
	return typeof value === 'string' ? value : '';
}

/** Distinguishes an existing string, including empty, from a missing key. */
function readOptionalString(source: Record<string, unknown>, key: string): string | undefined {
	const value = source[key];
	return typeof value === 'string' ? value : undefined;
}

export function isValidWorkerSlug(value: string): boolean {
	return value.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value);
}

function hasReservedWindowsDeviceBasename(value: string): boolean {
	const repository = /^[A-Za-z0-9-]+\/([A-Za-z0-9._-]+)$/.exec(value)?.[1];
	return repository ? /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(repository) : false;
}

export function isValidGithubRepository(value: string): boolean {
	const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(value);
	if (!match) return false;
	const owner = match[1]!;
	const repository = match[2]!;
	return (
		owner.length <= 39 &&
		repository.length <= 100 &&
		!owner.startsWith('-') &&
		!owner.endsWith('-') &&
		!owner.includes('--') &&
		!['.', '..'].includes(repository) &&
		!repository.endsWith('.') &&
		!repository.toLowerCase().endsWith('.git') &&
		// The generated clone directory must remain portable across ordinary Win32 filesystems.
		!hasReservedWindowsDeviceBasename(value)
	);
}

export function githubSlugProperty(value: string): string {
	if (!isValidGithubRepository(value)) {
		throw new Error(`Invalid GitHub repository: ${value}`);
	}
	return `githubSlug: '${value}'`;
}

interface GithubSlugMatch {
	start: number;
	end: number;
	value: string;
}

/**
 * Masks comments, strings, and template contents while retaining offsets and line
 * breaks. The remaining code supports the few required anchors without parsing TypeScript.
 */
function maskTypeScriptNonCode(source: string): string {
	const masked = source.split('');
	let index = 0;
	while (index < source.length) {
		const char = source[index];
		const next = source[index + 1];
		if (char === '/' && next === '/') {
			masked[index++] = ' ';
			masked[index++] = ' ';
			while (index < source.length && source[index] !== '\n') masked[index++] = ' ';
			continue;
		}
		if (char === '/' && next === '*') {
			masked[index++] = ' ';
			masked[index++] = ' ';
			while (index < source.length) {
				if (source[index] === '*' && source[index + 1] === '/') {
					masked[index++] = ' ';
					masked[index++] = ' ';
					break;
				}
				if (source[index] !== '\n' && source[index] !== '\r') masked[index] = ' ';
				index += 1;
			}
			continue;
		}
		if (char === "'" || char === '"' || char === '`') {
			const quote = char;
			index += 1;
			while (index < source.length) {
				if (source[index] === '\\') {
					masked[index++] = ' ';
					if (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
						masked[index] = ' ';
					}
					index += 1;
					continue;
				}
				if (source[index] === quote) {
					index += 1;
					break;
				}
				if (source[index] !== '\n' && source[index] !== '\r') masked[index] = ' ';
				index += 1;
			}
			continue;
		}
		index += 1;
	}
	return masked.join('');
}

function findGithubSlugProperty(source: string): GithubSlugMatch {
	const masked = maskTypeScriptNonCode(source);
	const initializers = [...masked.matchAll(/\bexport\s+const\s+SITE_CONFIG\s*=\s*\{/g)];
	if (initializers.length !== 1) {
		throw new Error(
			`Expected exactly one direct SITE_CONFIG initializer in src/lib/config/site.ts, found ${initializers.length}`
		);
	}

	const initializer = initializers[0]!;
	const open = initializer.index + initializer[0].lastIndexOf('{');
	let close = -1;
	let braceDepth = 1;
	for (let index = open + 1; index < masked.length; index += 1) {
		if (masked[index] === '{') braceDepth += 1;
		if (masked[index] === '}') {
			braceDepth -= 1;
			if (braceDepth === 0) {
				close = index;
				break;
			}
		}
	}
	if (close === -1) {
		throw new Error('Could not find the end of SITE_CONFIG in src/lib/config/site.ts');
	}

	const candidates: Array<GithubSlugMatch | undefined> = [];
	let segmentStart = open + 1;
	braceDepth = 1;
	let bracketDepth = 0;
	let parenthesisDepth = 0;
	for (let index = open + 1; index <= close; index += 1) {
		const char = masked[index];
		const atBoundary =
			index === close ||
			(char === ',' && braceDepth === 1 && bracketDepth === 0 && parenthesisDepth === 0);
		if (atBoundary) {
			const segment = masked.slice(segmentStart, index);
			const leading = /^\s*/.exec(segment)![0].length;
			const propertyStart = segmentStart + leading;
			if (
				masked.startsWith('githubSlug', propertyStart) &&
				!/[A-Za-z0-9_$]/.test(masked[propertyStart + 'githubSlug'.length] ?? '')
			) {
				let cursor = propertyStart + 'githubSlug'.length;
				while (/\s/.test(masked[cursor] ?? '')) cursor += 1;
				if (masked[cursor] !== ':') {
					candidates.push(undefined);
				} else {
					cursor += 1;
					while (/\s/.test(masked[cursor] ?? '')) cursor += 1;
					const quote = masked[cursor];
					const literalEnd =
						quote === "'" || quote === '"' ? masked.indexOf(quote, cursor + 1) : -1;
					const trailing = literalEnd === -1 ? '' : masked.slice(literalEnd + 1, index).trim();
					const value = literalEnd === -1 ? '' : source.slice(cursor + 1, literalEnd);
					candidates.push(
						literalEnd !== -1 && trailing === '' && !value.includes('\\')
							? { start: propertyStart, end: literalEnd + 1, value }
							: undefined
					);
				}
			}
			segmentStart = index + 1;
			continue;
		}
		if (char === '{') braceDepth += 1;
		else if (char === '}') braceDepth -= 1;
		else if (char === '[') bracketDepth += 1;
		else if (char === ']') bracketDepth -= 1;
		else if (char === '(') parenthesisDepth += 1;
		else if (char === ')') parenthesisDepth -= 1;
	}

	if (candidates.length === 0) {
		throw new Error('Could not find githubSlug as a direct property in src/lib/config/site.ts');
	}
	if (candidates.length !== 1) {
		throw new Error(
			`Expected exactly one direct githubSlug property in src/lib/config/site.ts, found ${candidates.length}`
		);
	}
	const match = candidates[0];
	if (!match) {
		throw new Error('githubSlug must use a direct string literal in src/lib/config/site.ts');
	}
	return match;
}

export function replaceGithubSlugSource(source: string, value: string): string {
	const replacement = githubSlugProperty(value);
	const match = findGithubSlugProperty(source);
	return source.slice(0, match.start) + replacement + source.slice(match.end);
}

/**
 * Returns the next `src/lib/content/legal-content-dates.ts`: every legal page dated `value`
 * after a legal identity change, otherwise `source` unchanged.
 */
export function updateLegalContentDatesSource(
	source: string,
	value: string,
	legalIdentityChanged: boolean
): string {
	if (!legalIdentityChanged) return source;
	if (!isIsoCalendarDate(value)) throw new Error(`Invalid legal content date: ${value}`);
	return `export const LEGAL_CONTENT_DATES = {
	privacy: '${value}',
	terms: '${value}',
	impressum: '${value}'
} as const;
`;
}

// ---------------------------------------------------------------------------
// README, worker name, lockfile
// ---------------------------------------------------------------------------

/** Escapes characters that would change the literal rendering of a Markdown heading. */
export function escapeMarkdownInline(value: string): string {
	return value.replace(/[\\`*_[\]<>&#~]/g, (char) => `\\${char}`);
}

interface MarkdownLine {
	start: number;
	end: number;
	fullEnd: number;
	content: string;
	lineBreak: '' | '\n' | '\r\n';
}

interface MarkdownFence {
	openLine: number;
	closeLine: number;
	marker: '`' | '~';
	length: number;
	info: string;
}

interface MarkdownHeading {
	line: number;
	level: number;
	text: string;
}

interface QuickStartCandidate {
	cloneLine: MarkdownLine;
	directoryLine: MarkdownLine;
	clone: string;
	directory: string;
}

interface ReadmeStructure {
	lines: MarkdownLine[];
	fences: MarkdownFence[];
	headings: MarkdownHeading[];
	quickStart: { line: number; end: number };
	candidate: QuickStartCandidate | undefined;
}

function markdownLines(source: string): MarkdownLine[] {
	const lines: MarkdownLine[] = [];
	let start = 0;
	while (start < source.length) {
		const lf = source.indexOf('\n', start);
		if (lf === -1) {
			lines.push({
				start,
				end: source.length,
				fullEnd: source.length,
				content: source.slice(start),
				lineBreak: ''
			});
			return lines;
		}
		const crlf = lf > start && source[lf - 1] === '\r';
		const end = crlf ? lf - 1 : lf;
		lines.push({
			start,
			end,
			fullEnd: lf + 1,
			content: source.slice(start, end),
			lineBreak: crlf ? '\r\n' : '\n'
		});
		start = lf + 1;
	}
	if (source === '' || source.endsWith('\n')) {
		lines.push({ start, end: start, fullEnd: start, content: '', lineBreak: '' });
	}
	return lines;
}

function openingFence(
	line: string
): { marker: '`' | '~'; length: number; info: string } | undefined {
	const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
	if (!match) return undefined;
	const marker = match[1]![0] as '`' | '~';
	const info = match[2]!.trim();
	if (marker === '`' && info.includes('`')) return undefined;
	return { marker, length: match[1]!.length, info };
}

function closesFence(line: string, fence: { marker: '`' | '~'; length: number }): boolean {
	const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
	return !!match && match[1]![0] === fence.marker && match[1]!.length >= fence.length;
}

function markdownHeading(line: string): { level: number; text: string } | undefined {
	const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
	if (!match) return undefined;
	const text = (match[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
	return { level: match[1]!.length, text };
}

function installationCandidate(lines: MarkdownLine[]): QuickStartCandidate | undefined {
	if (
		lines.length !== 4 ||
		lines[2]!.content !== 'bun install' ||
		lines[3]!.content !== 'bun run dev'
	) {
		return undefined;
	}
	const clone = lines[0]!.content;
	const directory = lines[1]!.content;
	const git = /^git clone https:\/\/github\.com\/[A-Za-z0-9-]+\/([A-Za-z0-9._-]+)\.git$/.exec(
		clone
	);
	if (!git || (directory !== `cd ${git[1]}` && directory !== `cd ./${git[1]}`)) return undefined;
	return { cloneLine: lines[0]!, directoryLine: lines[1]!, clone, directory };
}

function findReadmeStructure(source: string): ReadmeStructure {
	const lines = markdownLines(source);
	const fences: MarkdownFence[] = [];
	const headings: MarkdownHeading[] = [];
	let open: { line: number; marker: '`' | '~'; length: number; info: string } | undefined;
	for (let index = 0; index < lines.length; index += 1) {
		const content = lines[index]!.content;
		if (open) {
			if (closesFence(content, open)) {
				fences.push({
					openLine: open.line,
					closeLine: index,
					marker: open.marker,
					length: open.length,
					info: open.info
				});
				open = undefined;
			}
			continue;
		}
		const fence = openingFence(content);
		if (fence) {
			open = { line: index, ...fence };
			continue;
		}
		const heading = markdownHeading(content);
		if (heading) headings.push({ line: index, ...heading });
	}
	if (open) throw new Error('README.md contains an unterminated fenced code block');

	const quickStarts = headings.filter(({ level, text }) => level === 2 && text === 'Quick Start');
	if (quickStarts.length !== 1) {
		throw new Error(
			`Expected exactly one Quick Start H2 in README.md, found ${quickStarts.length}`
		);
	}
	const quickStart = quickStarts[0]!;
	const nextSection = headings.find(
		({ line, level }) => line > quickStart.line && (level === 1 || level === 2)
	);
	const sectionEnd = nextSection?.line ?? lines.length;
	const candidates = fences
		.filter(
			({ openLine, closeLine, info }) =>
				openLine > quickStart.line && closeLine < sectionEnd && info.toLowerCase() === 'bash'
		)
		.map(({ openLine, closeLine }) => installationCandidate(lines.slice(openLine + 1, closeLine)))
		.filter((candidate): candidate is QuickStartCandidate => candidate !== undefined);
	if (candidates.length > 1) {
		throw new Error(
			`Expected at most one Quick Start clone block in README.md, found ${candidates.length}`
		);
	}
	const candidate = candidates[0];
	if (candidate) {
		const cloneLine = lines.indexOf(candidate.cloneLine);
		const candidateLineBreaks = new Set(
			lines
				.slice(cloneLine - 1, cloneLine + 5)
				.map(({ lineBreak }) => lineBreak)
				.filter((lineBreak) => lineBreak !== '')
		);
		if (candidateLineBreaks.size > 1) throw new Error('Quick Start contains mixed line endings');
	}
	return {
		lines,
		fences,
		headings,
		quickStart: { line: quickStart.line, end: sectionEnd },
		candidate
	};
}

function repositorySentencePeriodBoundary(source: string, period: number): boolean {
	let cursor = period + 1;
	const afterPeriod = source[cursor];
	if (afterPeriod === undefined || /\s/.test(afterPeriod)) return true;

	const closing = /^[\])}"'’”]+/.exec(source.slice(cursor));
	if (!closing) return false;
	cursor += closing[0].length;
	const afterClosing = source[cursor];
	return afterClosing === undefined || /[\s,;:!?]/.test(afterClosing);
}

function repositoryUrlBoundary(source: string, end: number): boolean {
	const next = source[end];
	if (next === undefined) return true;
	if (source.startsWith('.git', end)) {
		const afterGit = source[end + 4];
		if (afterGit === '.') return repositorySentencePeriodBoundary(source, end + 4);
		return afterGit === undefined || !/[A-Za-z0-9._-]/.test(afterGit);
	}
	if (next === '.') return repositorySentencePeriodBoundary(source, end);
	return !/[A-Za-z0-9._-]/.test(next);
}

function replaceGithubRepositoryUrls(
	source: string,
	oldGithubUrl: string,
	githubUrl: string,
	excluded: Array<{ start: number; end: number }>
): string {
	let updated = '';
	let cursor = 0;
	for (;;) {
		const start = source.indexOf(oldGithubUrl, cursor);
		if (start === -1) return updated + source.slice(cursor);
		const end = start + oldGithubUrl.length;
		const protectedRange = excluded.some((range) => start >= range.start && start < range.end);
		updated += source.slice(cursor, start);
		updated += !protectedRange && repositoryUrlBoundary(source, end) ? githubUrl : oldGithubUrl;
		cursor = end;
	}
}

/** Writes the project's clone block into Quick Start, then updates the heading, template-only content and repository URLs. */
export function replaceReadmeSource(
	source: string,
	options: { brand: string; repository: string; oldGithubUrl: string; githubUrl: string }
): string {
	const { brand, repository, oldGithubUrl, githubUrl } = options;
	const repositoryBasename = repository.split('/')[1]!;
	const structure = findReadmeStructure(source);
	const quickStartRepository = /^git clone https:\/\/github\.com\/(.+)\.git$/.exec(
		structure.candidate?.clone ?? ''
	)?.[1];
	const previousGithubUrls = new Set([oldGithubUrl]);
	if (quickStartRepository && isValidGithubRepository(quickStartRepository)) {
		previousGithubUrls.add(`https://github.com/${quickStartRepository}`);
	}
	previousGithubUrls.delete(githubUrl);
	let updated = writeQuickStartBlock(source, structure, githubUrl, repositoryBasename);

	for (const previousGithubUrl of previousGithubUrls) {
		const updatedStructure = findReadmeStructure(updated);
		const excluded = updatedStructure.fences.map(({ openLine, closeLine }) => ({
			start: updatedStructure.lines[openLine]!.start,
			end: updatedStructure.lines[closeLine]!.fullEnd
		}));
		updated = replaceGithubRepositoryUrls(updated, previousGithubUrl, githubUrl, excluded);
	}
	updated = removeTemplateLiveDemoParagraph(updated, findReadmeStructure(updated));
	updated = removeTemplateOnlyRegions(updated, findReadmeStructure(updated));

	const finalStructure = findReadmeStructure(updated);
	const heading = finalStructure.headings.find(({ level }) => level === 1);
	if (!heading) throw new Error('Could not find the top-level heading in README.md');
	const headingLine = finalStructure.lines[heading.line]!;
	updated =
		updated.slice(0, headingLine.start) +
		`# ${escapeMarkdownInline(brand)}` +
		updated.slice(headingLine.end);
	return updated;
}

/**
 * Rewrites an existing clone block. Without one, the block replaces the template-only region in
 * Quick Start, or follows the Quick Start heading when the section has no such region.
 */
function writeQuickStartBlock(
	source: string,
	structure: ReadmeStructure,
	githubUrl: string,
	repositoryBasename: string
): string {
	const { lines, candidate, quickStart } = structure;
	if (candidate) {
		return (
			source.slice(0, candidate.cloneLine.start) +
			`git clone ${githubUrl}.git${candidate.cloneLine.lineBreak}cd ./${repositoryBasename}` +
			source.slice(candidate.directoryLine.end)
		);
	}
	const heading = lines[quickStart.line]!;
	const lineBreak = heading.lineBreak || '\n';
	const block = [
		'```bash',
		`git clone ${githubUrl}.git`,
		`cd ./${repositoryBasename}`,
		'bun install',
		'bun run dev',
		'```',
		''
	].join(lineBreak);
	const region = templateOnlyRanges(structure).find(
		({ start }) => start > heading.start && start < (lines[quickStart.end]?.start ?? source.length)
	);
	if (region) {
		return source.slice(0, region.start) + block + lineBreak + source.slice(region.end);
	}
	return (
		source.slice(0, heading.end) +
		lineBreak +
		lineBreak +
		block.slice(0, -lineBreak.length) +
		source.slice(heading.end)
	);
}

function liveDemoParagraphPattern(): RegExp {
	return /^> \[Live demo!\][^\r\n]*(?:\r?\n){2}/gm;
}

function liveDemoParagraphRanges(
	source: string,
	structure: ReadmeStructure
): Array<{ start: number; end: number }> {
	const fences = structure.fences.map(({ openLine, closeLine }) => ({
		start: structure.lines[openLine]!.start,
		end: structure.lines[closeLine]!.fullEnd
	}));
	return [...source.matchAll(liveDemoParagraphPattern())].flatMap((match) => {
		const start = match.index;
		if (start === undefined || fences.some((range) => start >= range.start && start < range.end)) {
			return [];
		}
		return [{ start, end: start + match[0].length }];
	});
}

function removeTemplateLiveDemoParagraph(source: string, structure: ReadmeStructure): string {
	const matches = liveDemoParagraphRanges(source, structure);
	if (matches.length > 1) {
		throw new Error(
			`Expected at most one live demo paragraph outside fences in README.md, found ${matches.length}`
		);
	}
	const match = matches[0];
	return match ? source.slice(0, match.start) + source.slice(match.end) : source;
}

const TEMPLATE_ONLY_START = '<!-- template-only -->';
const TEMPLATE_ONLY_END = '<!-- /template-only -->';

/** Finds marker-delimited README regions that only make sense before a project exists. */
function templateOnlyRanges(structure: ReadmeStructure): Array<{ start: number; end: number }> {
	const fenced = new Set(
		structure.fences.flatMap(({ openLine, closeLine }) =>
			Array.from({ length: closeLine - openLine + 1 }, (_, offset) => openLine + offset)
		)
	);
	const ranges: Array<{ start: number; end: number }> = [];
	let openLine: number | undefined;
	structure.lines.forEach(({ content }, index) => {
		if (fenced.has(index)) return;
		if (content === TEMPLATE_ONLY_START) {
			if (openLine !== undefined) throw new Error('README.md nests a template-only region');
			openLine = index;
		} else if (content === TEMPLATE_ONLY_END) {
			if (openLine === undefined) {
				throw new Error('README.md closes a template-only region that was never opened');
			}
			// Drop the blank line after the closing marker so the surrounding prose stays spaced once.
			const next = structure.lines[index + 1];
			const last = next?.content === '' ? next : structure.lines[index]!;
			ranges.push({ start: structure.lines[openLine]!.start, end: last.fullEnd });
			openLine = undefined;
		}
	});
	if (openLine !== undefined)
		throw new Error('README.md contains an unterminated template-only region');
	return ranges;
}

function removeTemplateOnlyRegions(source: string, structure: ReadmeStructure): string {
	return templateOnlyRanges(structure)
		.reverse()
		.reduce((updated, { start, end }) => updated.slice(0, start) + updated.slice(end), source);
}

/** Reports whether the README carries the generated identity in the exact Quick Start section. */
export function readmeShowsCompletedSetup(
	source: string,
	repository: string,
	brand: string
): boolean {
	let structure: ReadmeStructure;
	try {
		structure = findReadmeStructure(source);
	} catch {
		return false;
	}
	const repositoryBasename = repository.split('/')[1];
	if (!repositoryBasename || !structure.candidate) return false;
	const { clone, directory } = structure.candidate;
	if (
		clone !== `git clone https://github.com/${repository}.git` ||
		(directory !== `cd ${repositoryBasename}` && directory !== `cd ./${repositoryBasename}`)
	) {
		return false;
	}
	const heading = structure.headings.find(({ level }) => level === 1);
	let templateOnly: Array<{ start: number; end: number }>;
	try {
		templateOnly = templateOnlyRanges(structure);
	} catch {
		return false;
	}
	return (
		heading?.text === escapeMarkdownInline(brand) &&
		liveDemoParagraphRanges(source, structure).length === 0 &&
		templateOnly.length === 0
	);
}

function maskTomlNonCode(source: string): string {
	const masked = source.split('');
	let index = 0;
	while (index < source.length) {
		if (source[index] === '#') {
			while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
				masked[index++] = ' ';
			}
			continue;
		}

		const quote = source[index];
		if (quote !== "'" && quote !== '"') {
			index += 1;
			continue;
		}
		const multiline = source.startsWith(quote.repeat(3), index);
		const delimiterLength = multiline ? 3 : 1;
		index += delimiterLength;
		let closed = false;
		while (index < source.length) {
			if (multiline && source.startsWith(quote.repeat(3), index)) {
				index += 3;
				closed = true;
				break;
			}
			if (!multiline && source[index] === quote) {
				index += 1;
				closed = true;
				break;
			}
			if (!multiline && (source[index] === '\n' || source[index] === '\r')) break;
			if (quote === '"' && source[index] === '\\') {
				masked[index++] = ' ';
				if (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
					masked[index] = ' ';
				}
				index += 1;
				continue;
			}
			if (source[index] !== '\n' && source[index] !== '\r') masked[index] = ' ';
			index += 1;
		}
		if (!closed) throw new Error('Unsupported or unterminated string in wrangler.toml');
	}
	return masked.join('');
}

export function replaceWranglerNameSource(source: string, slug: string): string {
	const masked = maskTomlNonCode(source);
	const firstTable = /^[ \t]*\[\[?[^\r\n\]]+\]\]?[ \t]*$/m.exec(masked);
	const rootEnd = firstTable?.index ?? source.length;
	const root = masked.slice(0, rootEnd);
	const pattern = /^[ \t]*name[ \t]*=[ \t]*"[^"\r\n]*"[ \t]*(?=\r?$)/gm;
	const matches = [...root.matchAll(pattern)];
	if (matches.length !== 1) {
		throw new Error(
			`Expected exactly one name assignment in wrangler.toml, found ${matches.length}`
		);
	}
	const match = matches[0]!;
	const assignmentStart = match.index;
	const literalStart = masked.indexOf('"', assignmentStart);
	const literalEnd = masked.indexOf('"', literalStart + 1) + 1;
	return source.slice(0, literalStart) + JSON.stringify(slug) + source.slice(literalEnd);
}

export function replaceProductNameSource(source: string, slug: string): string {
	const pattern = /(\bPRODUCT = \{\s*name:[ \t]*)'[^'\\\r\n]*'/g;
	const matches = source.match(pattern);
	if (matches?.length !== 1) {
		throw new Error(
			`Expected exactly one PRODUCT name in infra/product.ts, found ${matches?.length ?? 0}`
		);
	}
	return source.replace(pattern, `$1'${slug}'`);
}

export function replaceWorkerNameSource(file: string, source: string, slug: string): string {
	return file.endsWith('.toml')
		? replaceWranglerNameSource(source, slug)
		: replaceProductNameSource(source, slug);
}

/** Synchronizes only the lockfile root name without recalculating dependencies. */
export function replaceLockRootNameSource(source: string, slug: string): string {
	const pattern = /("workspaces"\s*:\s*\{\s*""\s*:\s*\{\s*"name"\s*:\s*)"(?:[^"\\]|\\.)*"/g;
	const matches = source.match(pattern);
	if (matches?.length !== 1) {
		throw new Error(
			`Expected exactly one workspace root name in bun.lock, found ${matches?.length ?? 0}`
		);
	}
	return source.replace(pattern, (_match, prefix: string) => `${prefix}${JSON.stringify(slug)}`);
}

// ---------------------------------------------------------------------------
// PWA manifest, app.html
// ---------------------------------------------------------------------------

/**
 * Rewrites the top-level name and short_name in place, keeping the tab-indented formatting.
 * Deeper members such as shortcut names sit at a deeper indentation and stay untouched.
 */
export function replaceWebManifestNameSource(source: string, brand: string): string {
	let updated = source;
	for (const key of ['name', 'short_name']) {
		const pattern = new RegExp(`^(\\t"${key}"[ \\t]*:[ \\t]*)"(?:[^"\\\\\\r\\n]|\\\\.)*"`, 'gm');
		const matches = updated.match(pattern);
		if (matches?.length !== 1) {
			throw new Error(
				`Expected exactly one top-level ${key} in static/manifest.webmanifest, found ${matches?.length ?? 0}`
			);
		}
		updated = updated.replace(pattern, (_match, prefix: string) => prefix + JSON.stringify(brand));
	}
	const manifest = JSON.parse(updated) as Record<string, unknown>;
	if (manifest.name !== brand || manifest.short_name !== brand) {
		throw new Error('Could not update name and short_name in static/manifest.webmanifest');
	}
	return updated;
}

function escapeHtmlAttribute(value: string): string {
	return value.replace(
		/[&"<>]/g,
		(char) => `&${{ '&': 'amp', '"': 'quot', '<': 'lt', '>': 'gt' }[char]};`
	);
}

/** The iOS home-screen title is a literal in app.html, which cannot read LEGAL_CONFIG. */
export function replaceAppleWebAppTitleSource(source: string, brand: string): string {
	const pattern = /(<meta name="apple-mobile-web-app-title" content=)"[^"]*"/g;
	const matches = source.match(pattern);
	if (matches?.length !== 1) {
		throw new Error(
			`Expected exactly one apple-mobile-web-app-title meta tag in src/app.html, found ${matches?.length ?? 0}`
		);
	}
	return source.replace(
		pattern,
		(_match, prefix: string) => `${prefix}"${escapeHtmlAttribute(brand)}"`
	);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
	console.log('\nTemplate setup\n');

	const {
		slug: slugFlag,
		repo: repoFlag,
		brand: brandFlag,
		company: companyFlag,
		operator: operatorFlag,
		address: addressFlags,
		email: emailFlag,
		docs: docsFlag,
		without,
		archiveFiles: archiveList
	} = readFlags();

	let layout: SetupLayout;
	let packageFile: CanonicalFile;
	let lockFile: CanonicalFile | undefined;
	let workerFile: CanonicalFile;
	let readmeFile: CanonicalFile;
	let siteFile: CanonicalFile;
	let legalConfigFile: CanonicalFile;
	let legalDatesFile: CanonicalFile;
	let webManifestFile: CanonicalFile;
	let appHtmlFile: CanonicalFile;
	let docsCatalogFile: CanonicalFile;
	try {
		packageFile = inspectCanonicalFile(MANIFEST);
		layout = setupLayoutOf(JSON.parse(packageFile.source));
		const { files, creator } = layout;
		lockFile = inspectOptionalCanonicalFile(files.lock);
		workerFile = inspectCanonicalFile(files.worker);
		readmeFile = inspectCanonicalFile(files.readme);
		siteFile = inspectCanonicalFile(files.site);
		legalConfigFile = inspectCanonicalFile(files.legal);
		legalDatesFile = inspectCanonicalFile(files.legalDates);
		webManifestFile = inspectCanonicalFile(files.webManifest);
		appHtmlFile = inspectCanonicalFile(files.appHtml);
		docsCatalogFile = inspectCanonicalFile(files.docsCatalog);
		for (const file of [creator.workflow, creator.releaseWorkflow, ...creator.rootTests])
			inspectRemovalTarget(file, 'file');
		inspectRemovalTarget(creator.package, 'directory');
	} catch (error) {
		fail(errorMessage(error));
	}

	const oldDocs = docsCatalogState(docsCatalogFile.source);
	if (docsFlag !== undefined && oldDocs === 'custom') {
		fail(
			`--${docsFlag === 'on' ? 'with' : 'without'}-docs replaces the pages of ${layout.files.docsCatalog}, which holds a catalog setup did not write. Set its pages yourself; setup wrote nothing.`
		);
	}

	const removal =
		without.length > 0
			? await planSetRemoval(packageFile, without, archiveList, layout)
			: undefined;

	const legalConfig = await readLegalConfig(legalConfigFile).catch((error: unknown) =>
		fail(errorMessage(error))
	);
	const legalEmail = (legalConfig.email ?? {}) as Record<string, unknown>;
	const oldSlug = currentSlug(packageFile.source);
	const oldRepo = currentRepo(siteFile.source);
	const oldBrand = readString(legalConfig, 'brandName');
	// Preserve an existing string, including an empty one. Only a missing key gets a suggestion.
	const oldCompany = readOptionalString(legalConfig, 'companyName');
	const oldOperator = readString(legalConfig, 'operatorName');
	let oldAddress: LegalAddressState;
	try {
		oldAddress = readLegalAddress(legalConfig);
	} catch (error) {
		fail(errorMessage(error));
	}
	const oldUser = readString(legalEmail, 'user');
	const oldDomain = readString(legalEmail, 'domain');
	const oldTld = readString(legalEmail, 'tld');
	const oldEmail = oldUser && oldDomain && oldTld ? `${oldUser}@${oldDomain}.${oldTld}` : '';

	// A chosen template brand and hand-edited package name are valid only with a complete README state.
	const alreadySetUp = readmeShowsCompletedSetup(readmeFile.source, oldRepo, oldBrand);
	const stamped = legalConfig.configuredBySetup === true;
	// Only the template's own repository still holds the template legal identity.
	const templateIdentity = !stamped && !alreadySetUp && oldRepo === TEMPLATE_REPOSITORY;

	if (!interactive && !alreadySetUp) {
		// The three core values remain required until Quick Start carries the generated form.
		const missing: string[] = [];
		if (!slugFlag && oldSlug === TEMPLATE_SLUG) missing.push('--slug');
		if (!repoFlag && oldRepo === TEMPLATE_REPOSITORY) missing.push('--repo');
		if (!brandFlag) missing.push('--brand');
		if (missing.length > 0) {
			console.error(
				`Error: bun run setup needs --slug, --repo, --brand in non-interactive mode.\nMissing: ${missing.join(', ')}\nExample: bun run setup --slug my-app --repo owner/my-app --brand "My App"`
			);
			process.exit(1);
		}
	}

	// A legacy string cannot be split reliably, so every field needs an explicit value.
	if (oldAddress.kind === 'legacy') {
		console.log('LEGAL_CONFIG.address is still a single string:');
		for (const line of oldAddress.text.split(/\r?\n/)) console.log(`  ${line}`);
		console.log('Setup now stores it as street, postal code, city, and country fields.\n');
		const missing = ADDRESS_FIELDS.filter(({ key }) => addressFlags[key] === undefined);
		if (!interactive && missing.length > 0) {
			console.error(
				`Error: bun run setup needs --street, --postal-code, --city, --country to replace the address string.\nMissing: ${missing.map(({ flag }) => flag).join(', ')}`
			);
			process.exit(1);
		}
	}

	const slug = await resolveValue(
		slugFlag,
		'Project slug (lowercase, no spaces)',
		oldSlug,
		(value) =>
			isValidWorkerSlug(value)
				? undefined
				: 'slug must use 1-63 lowercase letters, numbers, or inner hyphens'
	);

	const repo = await resolveValue(repoFlag, 'GitHub repo (owner/name)', oldRepo, (value) => {
		if (hasReservedWindowsDeviceBasename(value)) {
			return 'repo basename must be safe for the generated cross-platform clone directory; Windows device names remain reserved before an extension';
		}
		return isValidGithubRepository(value)
			? undefined
			: 'repo must use a safe GitHub owner/name format';
	});

	const brand = await resolveValue(
		brandFlag,
		'Brand name (display name)',
		// Use titleCase only as a suggestion for the untouched template identity.
		!alreadySetUp && (oldBrand === '' || oldBrand === TEMPLATE_BRAND) ? titleCase(slug) : oldBrand,
		(value) =>
			value.trim() === '' ? 'brand must not be empty' : singleLineValidator('brand')(value)
	);

	const company = await resolveValue(
		companyFlag,
		'Company name (legal entity)',
		oldCompany ?? `${brand} Inc.`
	);

	const operator = await resolveValue(
		operatorFlag,
		'Operator name (person or org running the service)',
		templateIdentity ? PLACEHOLDER_IDENTITY.operatorName : oldOperator,
		singleLineValidator('operator')
	);

	// A legacy string offers no per-field default; the preflight above already showed it.
	const resolveAddressField = (key: AddressFieldKey) =>
		resolveValue(
			addressFlags[key],
			ADDRESS_FIELDS.find((field) => field.key === key)!.question,
			oldAddress.kind === 'legacy'
				? ''
				: templateIdentity
					? PLACEHOLDER_IDENTITY.address[key]
					: oldAddress.fields[key],
			(value) => validateAddressField(key, value)
		);
	const address: AddressFields = {
		streetAddress: await resolveAddressField('streetAddress'),
		postalCode: await resolveAddressField('postalCode'),
		addressLocality: await resolveAddressField('addressLocality'),
		addressCountry: await resolveAddressField('addressCountry')
	};

	const email = await resolveValue(
		emailFlag,
		'Contact email (user@domain.tld)',
		templateIdentity ? PLACEHOLDER_IDENTITY.email : oldEmail,
		(value) =>
			parseContactEmail(value)
				? undefined
				: `email must use the consumer-compatible user@domain.tld subset without URI separators or encoded localparts, got: ${value}`
	);
	const { user: emailUser, domain: emailDomain, tld: emailTld } = parseContactEmail(email)!;

	const docs = await resolveDocs(docsFlag, oldDocs);

	const githubUrl = `https://github.com/${repo}`;
	const oldGithubUrl = `https://github.com/${oldRepo}`;
	const setupDate = new Date().toISOString().slice(0, 10);
	const legalIdentityChanged =
		brand !== oldBrand ||
		company !== oldCompany ||
		operator !== oldOperator ||
		oldAddress.kind === 'legacy' ||
		ADDRESS_FIELDS.some(({ key }) => address[key] !== oldAddress.fields[key]) ||
		email !== oldEmail;

	// Compute every next canonical value before creating a staging directory.
	const nextLegalConfig = { ...legalConfig };
	nextLegalConfig.brandName = brand;
	nextLegalConfig.companyName = company;
	nextLegalConfig.operatorName = operator;
	nextLegalConfig.address =
		oldAddress.kind === 'fields' ? { ...oldAddress.object, ...address } : address;
	nextLegalConfig.email = { ...legalEmail, user: emailUser, domain: emailDomain, tld: emailTld };
	nextLegalConfig.configuredBySetup = true;

	let nextPackageJson: string;
	let nextWorker: string;
	let nextReadme: string;
	let nextSiteConfig: string;
	let nextLegalDates: string;
	let nextLegalSource: string;
	let nextLock: string | undefined;
	let nextWebManifest: string;
	let nextAppHtml: string;
	const nextDocsCatalog =
		docs === oldDocs || docs === 'custom' ? undefined : DOCS_CATALOG_SOURCES[docs];
	try {
		const pkg = removeMaintainerCliScripts(
			JSON.parse(removal?.manifest ?? packageFile.source),
			layout
		);
		pkg.name = slug;
		pkg.author = operator;
		nextPackageJson = JSON.stringify(pkg, null, '\t') + '\n';
		nextWorker = replaceWorkerNameSource(layout.files.worker, workerFile.source, slug);
		nextReadme = replaceReadmeSource(readmeFile.source, {
			brand,
			repository: repo,
			oldGithubUrl,
			githubUrl
		});
		nextSiteConfig = replaceGithubSlugSource(siteFile.source, repo);
		nextLegalDates = updateLegalContentDatesSource(
			legalDatesFile.source,
			setupDate,
			legalIdentityChanged
		);
		nextLegalSource = replaceLegalConfigSource(legalConfigFile.source, nextLegalConfig);
		nextLock = lockFile ? replaceLockRootNameSource(lockFile.source, slug) : undefined;
		nextWebManifest = replaceWebManifestNameSource(webManifestFile.source, brand);
		nextAppHtml = replaceAppleWebAppTitleSource(appHtmlFile.source, brand);
	} catch (error) {
		fail(errorMessage(error));
	}

	console.log(`\nApplying: slug=${slug}, repo=${repo}, brand="${brand}", docs=${docs}\n`);

	const deleted = removal && deleteSetFiles(removal);

	replaceLegalPair(legalConfigFile, nextLegalSource, legalDatesFile, nextLegalDates);
	console.log('  updated legal.ts');
	console.log(
		legalIdentityChanged
			? `  updated legal-content-dates.ts (Last Updated: ${setupDate})`
			: '  updated legal-content-dates.ts (content unchanged)'
	);

	replaceAtomically(packageFile, nextPackageJson);
	console.log('  updated package.json');
	for (const { file, next } of removal?.workspaceManifests ?? []) {
		replaceAtomically(file, next);
		console.log(`  updated ${file.rel}`);
	}

	if (lockFile && nextLock !== undefined) {
		replaceAtomically(lockFile, nextLock);
		console.log('  updated bun.lock (root name)');
	}

	replaceAtomically(workerFile, nextWorker);
	console.log(`  updated ${basename(layout.files.worker)}`);

	replaceAtomically(readmeFile, nextReadme);
	console.log('  updated README.md');

	replaceAtomically(siteFile, nextSiteConfig);
	console.log('  updated site.ts');

	replaceAtomically(webManifestFile, nextWebManifest);
	console.log('  updated manifest.webmanifest');

	replaceAtomically(appHtmlFile, nextAppHtml);
	console.log('  updated app.html');

	if (nextDocsCatalog !== undefined) {
		replaceAtomically(docsCatalogFile, nextDocsCatalog);
		console.log(`  updated catalog.ts (docs ${docs})`);
	}

	removeMaintainerCliFiles(layout);
	if (removal) writeSyncMarker(removal);
	else await recordForkPoint();

	if (removal && deleted) {
		console.log(
			`\nDeleted ${deleted.length} files of ${setWords(removal.sets)}. Template commit ${removal.holder} still holds them.`
		);
	}
	const { guidance } = layout;
	const steps = [
		...(removal
			? [
					`Update bun.lock without the dependencies of ${setWords(removal.sets)}: bun install`,
					'Check the lockfile: bun install --frozen-lockfile'
				]
			: []),
		`Replace ${guidance.logo} with your logo, then run: bun run generate:logos`,
		...(markerOmitsTests()
			? []
			: ['Refresh email snapshots: bun run test:unit -- email-snapshots.test.ts -u']),
		`Update editorial brand mentions in ${guidance.catalogs} (FAQ, hero, marketing prose, pricing tier names)`,
		`Rewrite the About and Contact placeholders and review the legal copy in ${guidance.legalCopy}`,
		'Keep each legal route page.md.ts summary aligned with that copy',
		`Review site.ts structured data and ${guidance.llms} access limits`,
		`Review ${guidance.supportInstructions}`
	];
	console.log('\nSetup complete. Next steps:');
	steps.forEach((step, index) => console.log(`  ${index + 1}. ${step}`));
	console.log('');
	rl?.close();
}

if (import.meta.main) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
