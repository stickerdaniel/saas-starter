import { createHash } from 'node:crypto';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Header, Parser, Pax, type EntryData } from 'tar';
import {
	CLI_VERSION,
	DOCS_FLAGS,
	isReservedWindowsDeviceName,
	isSetNameList,
	type SetName,
	type TemplateSetupFlag
} from './options.js';
import { MAX_ARCHIVE_BYTES } from './template.js';

export const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 20_000;
const MAX_PATH_DEPTH = 64;
const MAX_META_ENTRY_BYTES = 1024 * 1024;
export const SCAFFOLD_MARKER = '.saas-starter-scaffold.json';
const SETUP_SCRIPT = 'bun scripts/template-setup.ts';

interface ArchiveFile {
	path: string;
	type: 'file' | 'directory';
	data?: Buffer;
	mode: number;
}

export interface ValidatedArchive {
	files: ArchiveFile[];
	sha256: string;
	tree: TemplateTree;
	/** The sets that `templateProfiles` lets a project leave out. */
	profiles: SetName[];
	/** The optional setup flags that `templateSetupFlags` declares. */
	setupFlags: TemplateSetupFlag[];
}

export interface ArchiveValidationMetrics {
	treeParentLookups: number;
	aliasIndexComparisons: number;
	aliasDescendantVisits: number;
	aliasEntriesMaterialized: number;
	aliasBytesMaterialized: number;
}

interface ParsedEntry {
	path: string;
	type: 'file' | 'directory' | 'symlink';
	data?: Buffer;
	linkpath?: string;
	mode: number;
}

function fail(message: string): never {
	throw new Error(`Unsafe template archive: ${message}`);
}

function portableKey(value: string): string {
	return value
		.split('/')
		.map((segment) => segment.normalize('NFC').toLowerCase())
		.join('/');
}

function hasControlCharacter(value: string): boolean {
	return [...value].some((character) => {
		const code = character.codePointAt(0)!;
		return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
	});
}

function validatePortablePath(value: string): string[] {
	if (value === '' || value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) {
		fail(`absolute or empty path ${JSON.stringify(value)}`);
	}
	if (value.includes('\\')) fail(`backslash path ${JSON.stringify(value)}`);
	if (hasControlCharacter(value)) fail('control character in a path');
	const segments = value.split('/');
	if (segments.length > MAX_PATH_DEPTH) fail(`path depth exceeds ${MAX_PATH_DEPTH}`);
	for (const segment of segments) {
		if (segment === '' || segment === '.' || segment === '..')
			fail('empty or traversing path segment');
		if (/[<>"|?*:]/.test(segment)) fail(`Win32-reserved character in ${JSON.stringify(segment)}`);
		if (/[. ]$/.test(segment)) fail(`trailing dot or space in ${JSON.stringify(segment)}`);
		if (isReservedWindowsDeviceName(segment)) {
			fail(`reserved Windows device name ${JSON.stringify(segment)}`);
		}
		if (Buffer.byteLength(segment, 'utf8') > 255 || segment.length > 255) {
			fail(`path segment exceeds the portable length limit: ${JSON.stringify(segment)}`);
		}
	}
	return segments;
}

function validateRawSpelling(value: Buffer, kind: 'path' | 'link path'): void {
	const terminator = value.indexOf(0);
	const spelling = terminator === -1 ? value : value.subarray(0, terminator);
	if (spelling.includes(0x5c)) fail(`backslash ${kind} metadata`);
}

function validateRawHeaderSize(value: Buffer): void {
	const terminator = value.indexOf(0);
	const spelling = (terminator === -1 ? value : value.subarray(0, terminator))
		.toString('ascii')
		.trim();
	if (value[0] === 0xff || spelling.startsWith('-')) fail('negative archive entry size');
}

function validatePaxMetadata(body: Buffer): void {
	// Reject unsafe text records too, even ones node-tar's byte framing would skip.
	for (const line of body.toString('utf8').replace(/\n$/, '').split('\n')) {
		const length = Number.parseInt(line, 10);
		if (length !== Buffer.byteLength(line) + 1) continue;
		const payload = line.slice(`${length} `.length);
		const equals = payload.indexOf('=');
		if (equals === -1) continue;
		const key = payload.slice(0, equals);
		const value = payload.slice(equals + 1).replace(/\0.*/, '');
		if (key === 'size') {
			if (Number(value) < 0) fail('negative archive entry size');
			continue;
		}
		if (key !== 'path' && key !== 'linkpath') continue;
		if (value.includes('\\')) fail(`backslash ${key === 'path' ? 'path' : 'link path'} metadata`);
	}
	const parsed = Pax.parseBytes(body);
	if (parsed.path?.includes('\\')) fail('backslash path metadata');
	if (parsed.linkpath?.includes('\\')) fail('backslash link path metadata');
}

function validateRawTarMetadata(raw: Buffer): void {
	// ReadEntry normalizes separators on Windows, so validate only original metadata before parsing.
	let offset = 0;
	let entries = 0;
	let extended: Pax | undefined;
	let globalExtended: Pax | undefined;
	let longPath: string | undefined;
	let longLinkpath: string | undefined;
	while (offset + 512 <= raw.length) {
		const block = raw.subarray(offset, offset + 512);
		const named =
			longPath === undefined && longLinkpath === undefined
				? extended
				: Object.assign(Object.create(null), extended, {
						path: extended?.path ?? longPath,
						linkpath: extended?.linkpath ?? longLinkpath
					});
		let header: Header;
		try {
			header = new Header(block, 0, named, globalExtended);
		} catch {
			return;
		}
		if (header.nullBlock) {
			if (raw.subarray(offset).some((byte) => byte !== 0)) {
				fail('archive has data after its first null block');
			}
			return;
		}
		if (!header.cksumValid) return;
		validateRawHeaderSize(block.subarray(124, 136));
		if (header.size === undefined || !Number.isSafeInteger(header.size)) {
			fail('invalid archive entry size');
		}
		if (header.size < 0) fail('negative archive entry size');
		const isPax =
			header.type === 'ExtendedHeader' ||
			header.type === 'OldExtendedHeader' ||
			header.type === 'GlobalExtendedHeader';
		const isGnuPath = header.type === 'NextFileHasLongPath';
		const isGnuLink = header.type === 'NextFileHasLongLinkpath';
		const isMeta = isPax || isGnuPath || isGnuLink;
		if (!header.path && !isMeta) return;
		if (!isMeta && ++entries > MAX_ARCHIVE_ENTRIES) {
			fail(`archive contains more than ${MAX_ARCHIVE_ENTRIES} entries`);
		}

		validateRawSpelling(block.subarray(0, 100), 'path');
		validateRawSpelling(block.subarray(157, 257), 'link path');
		if (block.subarray(257, 263).toString('latin1') === 'ustar\0') {
			validateRawSpelling(block.subarray(345, 500), 'path');
		}

		const bodyStart = offset + 512;
		const paddedSize = Math.ceil(header.size / 512) * 512;
		const bodyEnd = bodyStart + header.size;
		const nextOffset = bodyStart + paddedSize;
		if (
			!Number.isSafeInteger(bodyStart) ||
			!Number.isSafeInteger(paddedSize) ||
			!Number.isSafeInteger(bodyEnd) ||
			!Number.isSafeInteger(nextOffset) ||
			bodyStart <= offset ||
			paddedSize < header.size ||
			bodyEnd < bodyStart ||
			nextOffset < bodyEnd ||
			nextOffset <= offset
		) {
			fail('invalid archive entry size');
		}
		if (bodyEnd > raw.length || nextOffset > raw.length) return;
		if (isMeta) {
			if (header.size > MAX_META_ENTRY_BYTES) {
				fail(`metadata entry exceeds ${MAX_META_ENTRY_BYTES} bytes`);
			}
			const body = raw.subarray(bodyStart, bodyEnd);
			if (body.length === 0) {
				// node-tar applies no metadata from an empty metadata entry.
			} else if (isPax) {
				validatePaxMetadata(body);
				if (header.type === 'GlobalExtendedHeader') {
					globalExtended = Pax.parseBytes(body, globalExtended, true);
				} else {
					extended = Pax.parseBytes(body, extended);
				}
			} else {
				validateRawSpelling(body, isGnuPath ? 'path' : 'link path');
				const nul = body.indexOf(0);
				const name = body.subarray(0, nul === -1 ? body.length : nul).toString('utf8');
				if (isGnuPath) longPath = name;
				else longLinkpath = name;
			}
		} else {
			extended = longPath = longLinkpath = undefined;
		}
		offset = nextOffset;
	}
}

function isRejectedTemplatePath(value: string): boolean {
	const lower = value.toLowerCase();
	const segments = lower.split('/');
	const basename = segments.at(-1)!;
	return (
		segments.includes('.git') ||
		lower === SCAFFOLD_MARKER ||
		lower.startsWith(`${SCAFFOLD_MARKER}.`) ||
		(basename.startsWith('.env') &&
			!['.env.schema', '.env-convex.schema', '.env.convex.example'].includes(basename)) ||
		(lower.startsWith('.claude/') && /^settings(?:\.local)?\.json$/.test(basename)) ||
		basename === 'handoff.md' ||
		basename.startsWith('.handoff')
	);
}

function parseTar(raw: Buffer): ParsedEntry[] {
	const parser = new Parser({ strict: true, maxMetaEntrySize: MAX_META_ENTRY_BYTES });
	parser.push(raw);
	parser.end();
	const entries: ParsedEntry[] = [];
	let current: { entry: EntryData; chunks: Uint8Array[] } | undefined;
	for (let event = parser.next(); event; event = parser.next()) {
		if (event.type === 'end') return entries;
		if (event.type === 'entry') {
			if (event.entry.ignore) throw new Error('tar parser ignored an archive entry');
			if (entries.length >= MAX_ARCHIVE_ENTRIES) {
				throw new Error(`archive contains more than ${MAX_ARCHIVE_ENTRIES} entries`);
			}
			current = { entry: event.entry, chunks: [] };
			continue;
		}
		if (!current) throw new Error(`tar ${event.type} event without an entry`);
		if (event.type === 'body') {
			current.chunks.push(event.data);
			continue;
		}
		entries.push(toParsedEntry(current.entry, Buffer.concat(current.chunks)));
		current = undefined;
	}
	throw new Error('tar archive has no end');
}

function toParsedEntry(entry: EntryData, data: Buffer): ParsedEntry {
	let type: ParsedEntry['type'];
	if (entry.type === 'File' || entry.type === 'OldFile' || entry.type === 'ContiguousFile') {
		type = 'file';
	} else if (entry.type === 'Directory' || entry.type === 'GNUDumpDir') {
		type = 'directory';
	} else if (entry.type === 'SymbolicLink') {
		type = 'symlink';
	} else {
		throw new Error(`unsupported tar entry type ${entry.type}`);
	}
	return {
		path: entry.path.replace(/\/$/, ''),
		type,
		data: type === 'file' ? data : undefined,
		linkpath: entry.linkpath,
		mode: entry.mode ?? (type === 'directory' ? 0o755 : 0o644)
	};
}

function validateTree(
	entries: ParsedEntry[],
	metrics?: ArchiveValidationMetrics
): Map<string, ParsedEntry> {
	const tree = new Map<string, ParsedEntry>();
	for (const entry of entries) {
		validatePortablePath(entry.path);
		if (isRejectedTemplatePath(entry.path)) fail(`forbidden template path ${entry.path}`);
		const key = portableKey(entry.path);
		if (tree.has(key)) fail(`duplicate or portable path collision at ${entry.path}`);
		tree.set(key, entry);
	}
	for (const [key, entry] of tree) {
		const segments = key.split('/');
		let parentKey = '';
		for (let index = 0; index < segments.length - 1; index++) {
			parentKey = parentKey === '' ? segments[index]! : `${parentKey}/${segments[index]}`;
			if (metrics) metrics.treeParentLookups += 1;
			const parent = tree.get(parentKey);
			if (parent && parent.type !== 'directory') fail(`file/parent conflict at ${entry.path}`);
		}
	}
	return tree;
}

function lowerBoundEntries(
	entries: Array<[string, ParsedEntry]>,
	key: string,
	metrics?: ArchiveValidationMetrics
): number {
	let low = 0;
	let high = entries.length;
	while (low < high) {
		const middle = low + Math.floor((high - low) / 2);
		if (metrics) metrics.aliasIndexComparisons += 1;
		if (entries[middle]![0] < key) low = middle + 1;
		else high = middle;
	}
	return low;
}

function materializeAliases(
	entries: ParsedEntry[],
	metrics?: ArchiveValidationMetrics
): ParsedEntry[] {
	const tree = validateTree(entries, metrics);
	const indexedEntries = [...tree.entries()].sort(([left], [right]) =>
		left < right ? -1 : left > right ? 1 : 0
	);
	const result = entries.filter((entry) => entry.type !== 'symlink');
	let bytes = result.reduce((total, entry) => total + (entry.data?.length ?? 0), 0);
	const add = (sourceItem: ParsedEntry, destination: string) => {
		const dataBytes = sourceItem.data?.length ?? 0;
		if (result.length === MAX_ARCHIVE_ENTRIES) {
			fail('alias materialization exceeds the entry limit');
		}
		if (bytes + dataBytes > MAX_DECOMPRESSED_BYTES) {
			fail('alias materialization exceeds the size limit');
		}
		const key = portableKey(destination);
		if (tree.has(key) && tree.get(key)?.type !== 'symlink') {
			fail(`alias collision at ${destination}`);
		}
		const entry = {
			...sourceItem,
			path: destination,
			data: sourceItem.data ? Buffer.from(sourceItem.data) : undefined
		};
		tree.set(key, entry);
		result.push(entry);
		bytes += dataBytes;
		if (metrics) {
			metrics.aliasEntriesMaterialized += 1;
			metrics.aliasBytesMaterialized += dataBytes;
		}
	};

	for (const alias of entries.filter((entry) => entry.type === 'symlink')) {
		let source: string;
		if (alias.path === 'CLAUDE.md' && alias.linkpath === 'AGENTS.md') {
			source = 'AGENTS.md';
		} else {
			const match = /^\.claude\/skills\/([^/]+)$/.exec(alias.path);
			if (!match || alias.linkpath !== `../../.agents/skills/${match[1]}`) {
				fail(`unknown symbolic link ${alias.path}`);
			}
			source = `.agents/skills/${match[1]}`;
		}
		const sourceKey = portableKey(source);
		const sourceEntry = tree.get(sourceKey);
		if (!sourceEntry || sourceEntry.type === 'symlink') {
			fail(`symbolic link target is missing: ${alias.path}`);
		}
		const descendants = [sourceEntry];
		const descendantPrefix = `${sourceKey}/`;
		for (
			let index = lowerBoundEntries(indexedEntries, descendantPrefix, metrics);
			index < indexedEntries.length && indexedEntries[index]![0].startsWith(descendantPrefix);
			index++
		) {
			if (metrics) metrics.aliasDescendantVisits += 1;
			descendants.push(indexedEntries[index]![1]);
		}
		if (descendants.some((entry) => entry.type === 'symlink')) {
			fail(`symbolic link target contains another link: ${alias.path}`);
		}
		for (const sourceItem of descendants) {
			const suffix = sourceItem.path.slice(source.length);
			const destination = `${alias.path}${suffix}`;
			validatePortablePath(destination);
			add(sourceItem, destination);
		}
	}

	validateTree(result, metrics);
	return result;
}

function stripArchiveRoot(entries: ParsedEntry[]): ParsedEntry[] {
	if (entries.length === 0) fail('archive is empty');
	let root: string | undefined;
	const stripped: ParsedEntry[] = [];
	for (const entry of entries) {
		const segments = validatePortablePath(entry.path);
		if (root === undefined) root = segments[0]!;
		if (portableKey(segments[0]!) !== portableKey(root)) fail('archive contains multiple roots');
		if (segments.length === 1) {
			if (entry.type !== 'directory') fail('archive root is not a directory');
			continue;
		}
		const relativePath = segments.slice(1).join('/');
		stripped.push({ ...entry, path: relativePath });
	}
	if (stripped.length === 0) fail('archive root has no contents');
	return stripped;
}

interface ContractInput {
	readonly revision: string;
	readonly manifest: Record<string, unknown>;
	readonly entries: readonly ParsedEntry[];
}

interface ArchiveContract {
	/** The regular files public setup reads, at their paths in the archive. */
	readonly requiredFiles: readonly string[];
	/** The docs catalog that the docs flags rewrite, required while `templateSetupFlags` names one. */
	readonly docsCatalog: string;
	readonly requiredWorkspaces: readonly string[];
	readonly tree: (input: ContractInput) => {
		readonly version: number;
		readonly workspaces?: readonly string[];
	};
}

function workspaceContract<Version extends number>(version: Version, workerFile: string) {
	return {
		requiredFiles: [
			'package.json',
			'bun.lock',
			'scripts/template-setup.ts',
			workerFile,
			'README.md',
			'packages/product-config/src/config/site.ts',
			'packages/product-config/src/config/legal.ts',
			'apps/web/src/lib/content/legal-content-dates.ts',
			'apps/web/src/lib/content/legal-metadata.ts',
			'apps/web/src/app.html',
			'apps/web/static/manifest.webmanifest',
			'packages/backend/convex.json',
			'packages/backend/convex/_generated/api.d.ts'
		],
		docsCatalog: 'apps/web/src/lib/docs/catalog.ts',
		requiredWorkspaces: ['apps/web'],
		tree: (input: ContractInput) =>
			({ version, workspaces: workspaceMembers(input, version) }) as const
	} as const;
}

/**
 * The contract of each `templateSetupVersion`: the files setup reads and the tree the creator
 * admits. Version 3 holds the version 2 files at their workspace paths, with the four files that
 * its setup and its first install read. Version 4 names the Worker in the stack product config
 * in place of wrangler.toml.
 */
export const ARCHIVE_CONTRACTS = {
	2: {
		requiredFiles: [
			'package.json',
			'bun.lock',
			'scripts/template-setup.ts',
			'wrangler.toml',
			'README.md',
			'src/lib/config/site.ts',
			'src/lib/config/legal.ts',
			'src/lib/content/legal-content-dates.ts',
			'src/lib/content/legal-metadata.ts'
		],
		docsCatalog: 'src/lib/docs/catalog.ts',
		requiredWorkspaces: [],
		tree: () => ({ version: 2 }) as const
	},
	3: workspaceContract(3, 'apps/web/wrangler.toml'),
	4: workspaceContract(4, 'infra/product.ts')
} as const satisfies Record<number, ArchiveContract>;

export type TemplateSetupVersion = keyof typeof ARCHIVE_CONTRACTS;

export type TemplateTree = ReturnType<(typeof ARCHIVE_CONTRACTS)[TemplateSetupVersion]['tree']>;

function isTemplateSetupVersion(value: unknown): value is TemplateSetupVersion {
	return typeof value === 'number' && Object.hasOwn(ARCHIVE_CONTRACTS, value);
}

const TEMPLATE_SETUP_FLAGS: readonly string[] = Object.values(DOCS_FLAGS);

function isTemplateSetupFlagList(value: unknown): value is TemplateSetupFlag[] {
	return (
		Array.isArray(value) &&
		new Set(value).size === value.length &&
		value.every((flag) => typeof flag === 'string' && TEMPLATE_SETUP_FLAGS.includes(flag))
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const WORKSPACE_DIRECTORY = /^[\w.-]+(?:\/[\w.-]+)*$/;
const CREATOR_DIRECTORY = 'packages/create-saas-starter';
const DEPENDENCY_FIELDS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies'
] as const;

/**
 * The workspace directories that the root manifest's `workspaces` admits. A pattern is a literal
 * directory, which must hold a `package.json`, or `<dir>/*`, which names every directory directly
 * below `<dir>` that holds one, except a dot directory. Each pattern needs a member, members need
 * distinct names, and each `workspace:` dependency of a member names a member.
 */
function workspaceMembers(
	{ revision, manifest, entries }: ContractInput,
	version: number
): string[] {
	function refuse(detail: string): never {
		throw new Error(`Template revision ${revision} with templateSetupVersion ${version} ${detail}`);
	}
	const manifests = new Map(
		entries
			.filter((entry) => entry.type === 'file' && entry.path.endsWith('/package.json'))
			.map((entry) => [entry.path.slice(0, -'/package.json'.length), entry])
	);
	const patterns = manifest.workspaces;
	if (!Array.isArray(patterns) || patterns.length === 0) {
		refuse('declares no list of workspace patterns in package.json.');
	}
	const members = new Set<string>();
	for (const pattern of patterns) {
		const directory = typeof pattern === 'string' ? pattern.replace(/\/\*$/, '') : undefined;
		if (
			directory === undefined ||
			!WORKSPACE_DIRECTORY.test(directory) ||
			directory.split('/').some((segment) => segment === '.' || segment === '..')
		) {
			refuse(
				`declares the workspace pattern ${JSON.stringify(pattern)}, which is neither a directory nor <dir>/*.`
			);
		}
		if (directory === CREATOR_DIRECTORY || directory.startsWith(`${CREATOR_DIRECTORY}/`)) {
			refuse(
				`declares the workspace pattern ${pattern}, which lies in ${CREATOR_DIRECTORY}, and setup removes that directory.`
			);
		}
		if (pattern === directory) {
			if (!manifests.has(directory)) {
				refuse(`names the workspace ${directory}, and ${directory}/package.json is missing.`);
			}
			members.add(directory);
			continue;
		}
		const found = [...manifests.keys()].filter((member) => {
			const name = member.slice(directory.length + 1);
			return member.startsWith(`${directory}/`) && !name.includes('/') && !name.startsWith('.');
		});
		if (found.length === 0) {
			refuse(
				`declares the workspace pattern ${pattern}, and no directory directly below ${directory}/ holds a package.json.`
			);
		}
		for (const member of found) members.add(member);
	}
	const sorted = [...members].sort();
	const names = new Map<string, string>();
	const declared = sorted.map((member) => {
		const path = `${member}/package.json`;
		let value: unknown;
		try {
			value = JSON.parse(manifests.get(member)!.data!.toString('utf8'));
		} catch {
			refuse(`holds invalid JSON in ${path}.`);
		}
		if (!isRecord(value) || typeof value.name !== 'string' || value.name === '') {
			refuse(`holds no package name in ${path}.`);
		}
		const name: string = value.name;
		const other = names.get(name);
		if (other) refuse(`names two workspaces ${JSON.stringify(name)}: ${other} and ${path}.`);
		names.set(name, path);
		return { path, value };
	});
	for (const { path, value } of declared) {
		for (const field of DEPENDENCY_FIELDS) {
			const dependencies = value[field];
			if (!isRecord(dependencies)) continue;
			for (const [dependency, range] of Object.entries(dependencies)) {
				if (typeof range === 'string' && range.startsWith('workspace:') && !names.has(dependency)) {
					refuse(`declares ${dependency} as ${range} in ${path}, and no workspace has that name.`);
				}
			}
		}
	}
	return sorted;
}

function validateTemplateContract(
	entries: ParsedEntry[],
	revision: string
): Pick<ValidatedArchive, 'tree' | 'profiles' | 'setupFlags'> {
	const tree = new Map(entries.map((entry) => [portableKey(entry.path), entry]));
	const requireFile = (requiredFile: string, version?: TemplateSetupVersion) => {
		const entry = tree.get(portableKey(requiredFile));
		if (entry?.type !== 'file' || entry.path !== requiredFile) {
			const contract = version === undefined ? '' : ` for templateSetupVersion ${version}`;
			fail(
				`public setup requires regular file ${requiredFile}${contract} of template revision ${revision}`
			);
		}
		return entry;
	};
	let value: unknown;
	try {
		value = JSON.parse(requireFile('package.json').data!.toString('utf8'));
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		fail(`package.json of template revision ${revision} is invalid JSON`);
	}
	const manifest = isRecord(value) ? value : {};
	const version = manifest.templateSetupVersion;
	if (!isTemplateSetupVersion(version)) {
		throw new Error(
			`Template revision ${revision} declares templateSetupVersion ${JSON.stringify(version)}, and create-saas-starter ${CLI_VERSION} reads only ${Object.keys(ARCHIVE_CONTRACTS).join(', ')}.`
		);
	}
	const setup = isRecord(manifest.scripts) ? manifest.scripts.setup : undefined;
	if (setup !== SETUP_SCRIPT) {
		throw new Error(
			`Template revision ${revision} declares the setup script ${JSON.stringify(setup)}, and create-saas-starter ${CLI_VERSION} runs only ${JSON.stringify(SETUP_SCRIPT)}.`
		);
	}
	const contract = ARCHIVE_CONTRACTS[version];
	for (const requiredFile of contract.requiredFiles) requireFile(requiredFile, version);
	const profiles = manifest.templateProfiles ?? [];
	if (!isSetNameList(profiles)) {
		throw new Error(
			`Template revision ${revision} declares a templateProfiles value that create-saas-starter ${CLI_VERSION} does not accept. It accepts a list of distinct names of lowercase letters, numbers, and inner hyphens.`
		);
	}
	const setupFlags = manifest.templateSetupFlags === undefined ? [] : manifest.templateSetupFlags;
	if (!isTemplateSetupFlagList(setupFlags)) {
		throw new Error(
			`Template revision ${revision} declares a templateSetupFlags value that create-saas-starter ${CLI_VERSION} does not accept. It accepts a list of distinct names from ${JSON.stringify(TEMPLATE_SETUP_FLAGS)}.`
		);
	}
	if (setupFlags.length > 0) requireFile(contract.docsCatalog, version);
	const archiveTree = contract.tree({ revision, manifest, entries });
	const members: readonly string[] = 'workspaces' in archiveTree ? archiveTree.workspaces : [];
	for (const workspace of contract.requiredWorkspaces) {
		if (!members.includes(workspace)) {
			throw new Error(
				`Template revision ${revision} with templateSetupVersion ${version} has no workspace ${workspace} with a regular file ${workspace}/package.json.`
			);
		}
	}
	return { tree: archiveTree, profiles, setupFlags };
}

/** Validates the archive of template revision `revision` against the contract its manifest names. */
export async function validateTemplateArchive(
	compressed: Buffer,
	revision: string,
	metrics?: ArchiveValidationMetrics
): Promise<ValidatedArchive> {
	if (compressed.length === 0 || compressed.length > MAX_ARCHIVE_BYTES) {
		fail(`compressed archive must be at most ${MAX_ARCHIVE_BYTES} bytes`);
	}
	let raw: Buffer;
	try {
		raw = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_BYTES + 1 });
	} catch (error) {
		throw new Error(
			`Unsafe template archive: gzip decompression failed: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error }
		);
	}
	if (raw.length > MAX_DECOMPRESSED_BYTES) fail('decompressed archive exceeds the size limit');
	validateRawTarMetadata(raw);
	const parsed = parseTar(raw);
	const rooted = stripArchiveRoot(parsed);
	const materialized = materializeAliases(rooted, metrics);
	const contract = validateTemplateContract(materialized, revision);
	return {
		...contract,
		files: materialized.map((entry) => ({
			path: entry.path,
			type: entry.type as 'file' | 'directory',
			data: entry.data,
			mode: entry.type === 'directory' ? 0o755 : 0o644 | (entry.mode & 0o111)
		})),
		sha256: createHash('sha256').update(compressed).digest('hex')
	};
}

export function archivePathForTarget(target: string, relativePath: string): string {
	const segments = validatePortablePath(relativePath);
	const destination = path.join(target, ...segments);
	const fromTarget = path.relative(target, destination);
	if (
		fromTarget === '..' ||
		fromTarget.startsWith(`..${path.sep}`) ||
		path.isAbsolute(fromTarget)
	) {
		fail(`target escape at ${relativePath}`);
	}
	return destination;
}
