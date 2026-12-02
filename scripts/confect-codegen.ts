#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withCheckoutLock } from './checkout-lock';
import { generateAuthoredContent } from './generate-authored-content';
import { sanitizedGitEnv } from './git-context';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

export const CONFECT_DIR = 'src/lib/confect';
export const CONFECT_GENERATED_DIR = `${CONFECT_DIR}/_generated`;
export const CONVEX_DIR = 'src/lib/convex';
const CONVEX_GENERATED_DIR = `${CONVEX_DIR}/_generated`;
const CONVEX_CONFIG = `${CONVEX_DIR}/convex.config.ts`;
const RESERVED_CONVEX_MODULES: ReadonlySet<string> = new Set(
	['schema.ts', 'http.ts', 'crons.ts', 'auth.config.ts'].map((name) => `${CONVEX_DIR}/${name}`)
);
const WRITE_ROOTS = [CONVEX_GENERATED_DIR, CONFECT_GENERATED_DIR];
const LEGACY_SCHEMA = `${CONFECT_DIR}/schema.ts`;
const SPEC_SUFFIX = '.spec.ts';
const SPEC_EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set([
	'_generated',
	'tables',
	'middleware'
]);
const CLI_ENTRY = 'node_modules/@confect/cli/bin/confect.mjs';
const NODE_MODULES = 'node_modules';
const STORE_DIRECTORY = '.bun';
const GIT_DIRECTORY = '.git';
const PACKAGE_MANIFEST = 'package.json';
const MEMBER_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies'] as const;
const BACKEND_SECTIONS = [...MEMBER_SECTIONS, 'devDependencies'] as const;
const IGNORED_GENERATED_SOURCES = [
	'src/lib/emails/generated',
	'src/lib/confect/convex-env.d.ts',
	'src/lib/confect/support/instructions.generated.ts',
	CONVEX_GENERATED_DIR
];
const GENERATED_MODULE =
	/^(?:"use node";\n\n)?import registeredFunctions from "[^"\n]*\/_generated\/registeredFunctions\/[^"\n]+";\n\n(?:export const experimental_reuseContext = true;\n\n)?(?:export const (\w+) = registeredFunctions\.\1;\n)*$/;

export type CapabilityProfile = 'local' | 'test';

export type Manifest = ReadonlyMap<string, string>;

export type Codegen = (scratch: string, profile: CapabilityProfile) => void;

export type ScratchOptions = {
	codegen?: Codegen;
	prepare?: (scratch: string) => void;
};

export type Scratch = { parent: string; backend: string };

type Section = (typeof BACKEND_SECTIONS)[number];

type Declaration = { name: string; peer: boolean; optional: boolean };

type AncestorLink = { directory: string; name: string; target: string };

type Closure = {
	backend: string;
	members: ReadonlySet<string>;
	ancestorLinks: readonly AncestorLink[];
};

export type CodegenResult = {
	added: readonly string[];
	changed: readonly string[];
	removed: readonly string[];
};

export type Push = (scratch: string, signal: AbortSignal) => Promise<void>;

export type GenerateOptions = {
	codegen?: Codegen;
	generateContent?: () => void;
	signal?: AbortSignal;
	onWait?: () => void;
};

type Change = 'created' | 'changed' | 'deleted';

export class CodegenError extends Error {
	override name = 'CodegenError';
}

const GITLINK_MODE = '160000';
const FILE_PREFIX = 'file:';
const LINK_PREFIX = 'link:';

export function manifest(
	directory: string,
	options: { exclude?: (relative: string) => boolean } = {}
): Manifest {
	const entries = new Map<string, string>();
	if (!existsSync(directory)) return entries;
	const visit = (relative: string) => {
		for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true })) {
			const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
			if (options.exclude?.(child)) continue;
			const absolute = path.join(directory, child);
			if (entry.isSymbolicLink()) entries.set(child, `${LINK_PREFIX}${readlinkSync(absolute)}`);
			else if (entry.isDirectory()) visit(child);
			else if (entry.isFile()) entries.set(child, `${FILE_PREFIX}${hashFile(absolute)}`);
			else throw new CodegenError(`${absolute} is neither a file, a directory nor a link.`);
		}
	};
	visit('');
	return new Map([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function manifestDifference(expected: Manifest, actual: Manifest): string[] {
	const paths = new Set([...expected.keys(), ...actual.keys()]);
	return [...paths].filter((file) => expected.get(file) !== actual.get(file)).sort();
}

function hashFile(file: string): string {
	return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function assertRegularFiles(entries: Manifest, directory: string): void {
	const links = [...entries].filter(([, entry]) => !entry.startsWith(FILE_PREFIX));
	if (links.length > 0) {
		throw new CodegenError(
			`${directory} may hold only regular files and directories; found links: ${links.map(([file]) => file).join(', ')}`
		);
	}
}

function assertRealDirectories(root: string, relative: string): void {
	const segments = relative.split('/');
	for (let index = 1; index <= segments.length; index++) {
		const current = path.join(root, ...segments.slice(0, index));
		let stats;
		try {
			stats = lstatSync(current);
		} catch {
			return;
		}
		if (stats.isSymbolicLink() || !stats.isDirectory()) {
			throw new CodegenError(`${current} must be a real directory, not a link or a file.`);
		}
	}
}

function assertRealWriteRoots(root: string): void {
	for (const directory of WRITE_ROOTS) assertRealDirectories(root, directory);
}

export function bunExecutable(): string {
	return process.versions.bun ? process.execPath : 'bun';
}

function git(root: string, args: string[]) {
	return spawnSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		env: sanitizedGitEnv(),
		maxBuffer: 256 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'pipe']
	});
}

function gitLsFiles(root: string, args: string[]): string[] {
	const result = git(root, ['ls-files', '-z', ...args]);
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new CodegenError(`git ls-files failed in ${root}:\n${result.stderr}`);
	}
	return result.stdout.split('\0').filter((entry) => entry !== '');
}

function assertNoGitlinks(root: string): void {
	const gitlinks = gitLsFiles(root, ['--stage'])
		.filter((entry) => entry.startsWith(`${GITLINK_MODE} `))
		.map((entry) => entry.slice(entry.indexOf('\t') + 1));
	if (gitlinks.length > 0) {
		throw new CodegenError(
			`${gitlinks.join(', ')} ${gitlinks.length === 1 ? 'is a submodule' : 'are submodules'} in the Git index and cannot be copied.`
		);
	}
}

function* walk(
	root: string,
	relative = '',
	installs: 'skipped' | 'named' = 'skipped'
): Generator<string> {
	for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
		if (entry.name === GIT_DIRECTORY) continue;
		const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
		if (entry.name === NODE_MODULES) {
			if (installs === 'named') yield child;
		} else if (entry.isDirectory()) yield* walk(root, child, installs);
		else yield child;
	}
}

function walkedFiles(root: string): string[] {
	return [...walk(root)];
}

function holdsEvery(listed: ReadonlySet<string>, directory: string): boolean {
	let files = 0;
	for (const file of walk(directory, '', 'named')) {
		if (!listed.has(path.join(directory, file))) return false;
		files += 1;
	}
	return files > 0;
}

function hasEntry(file: string): boolean {
	try {
		lstatSync(file);
		return true;
	} catch {
		return false;
	}
}

function isWithin(file: string, directory: string, paths: typeof path = path): boolean {
	const relative = paths.relative(directory, file);
	return (
		relative === '' ||
		(relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative))
	);
}

function inStore(file: string): boolean {
	const segments = file.split(path.sep);
	const depth = segments.at(-2)?.startsWith('@') ? 2 : 1;
	const [nodeModules, store, , packages] = segments.slice(-depth - 4, -depth);
	return nodeModules === NODE_MODULES && store === STORE_DIRECTORY && packages === NODE_MODULES;
}

function isInstalled(entry: string): boolean {
	if (!lstatSync(entry).isSymbolicLink()) return true;
	return inStore(path.resolve(path.dirname(entry), readlinkSync(entry)));
}

function gitHolds(member: string): boolean {
	if (hasEntry(path.join(member, GIT_DIRECTORY))) {
		const top = git(member, ['rev-parse', '--is-inside-work-tree', '--show-prefix']);
		const [inside, prefix] = top.status === 0 ? top.stdout.split(/\r?\n/) : [];
		if (inside !== 'true' || prefix !== '') {
			throw new CodegenError(
				`${member} has a .git entry but is not the top level of a Git checkout.`
			);
		}
		return true;
	}
	const inside = git(member, ['rev-parse', '--is-inside-work-tree']);
	if (inside.status !== 0 || inside.stdout.trim() !== 'true') return false;
	return git(member, ['check-ignore', '-q', '--', '.']).status === 1;
}

function namedFiles(member: string, source: string): string[] {
	const absolute = path.join(member, source);
	if (!hasEntry(absolute)) return [];
	if (!lstatSync(absolute).isDirectory()) return [source];
	return walkedFiles(absolute).map((file) => `${source}/${file}`);
}

function ignoredGeneratedFiles(member: string): string[] {
	return IGNORED_GENERATED_SOURCES.flatMap((source) => namedFiles(member, source));
}

function gitFiles(member: string): string[] {
	assertNoGitlinks(member);
	return [
		...gitLsFiles(member, ['--cached', '--others', '--exclude-standard']),
		...ignoredGeneratedFiles(member)
	];
}

function memberFiles(member: string, excluded: string): string[] {
	return (gitHolds(member) ? gitFiles(member) : walkedFiles(member))
		.filter((file) => !file.split('/').includes(NODE_MODULES))
		.map((file) => path.join(member, file))
		.filter((file) => !isWithin(file, excluded));
}

function isObject(value: unknown): value is { readonly [key: string]: unknown } {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function declarations(member: string, sections: readonly Section[]): Declaration[] {
	const file = path.join(member, PACKAGE_MANIFEST);
	const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
	if (!isObject(parsed)) throw new CodegenError(`${file} is not a JSON object.`);
	const meta = parsed.peerDependenciesMeta;
	const declared = new Map<string, Declaration>();
	for (const section of sections) {
		const entries = parsed[section];
		if (entries === undefined) continue;
		if (!isObject(entries)) throw new CodegenError(`${file} has a ${section} that is no object.`);
		const peer = section === 'peerDependencies';
		for (const name of Object.keys(entries)) {
			const flags = isObject(meta) ? meta[name] : undefined;
			const optional =
				section === 'optionalDependencies' || (peer && isObject(flags) && flags.optional === true);
			const previous = declared.get(name);
			declared.set(name, {
				name,
				peer: peer && (previous?.peer ?? true),
				optional: optional && (previous?.optional ?? true)
			});
		}
	}
	return [...declared.values()];
}

function lookupDirectories(member: string, peer: boolean): string[] {
	const parent = path.dirname(member);
	return !peer || parent === member ? [member] : [member, ...lookupDirectories(parent, true)];
}

function backendClosure(root: string): Closure {
	const backend = realpathSync.native(root);
	const members = new Set([backend]);
	const ancestorLinks: AncestorLink[] = [];
	for (const member of members) {
		const sections = member === backend ? BACKEND_SECTIONS : MEMBER_SECTIONS;
		for (const { name, peer, optional } of declarations(member, sections)) {
			const directory = lookupDirectories(member, peer).find((candidate) =>
				existsSync(path.join(candidate, NODE_MODULES, name))
			);
			if (directory === undefined) {
				if (optional) continue;
				throw new CodegenError(
					`${path.join(member, PACKAGE_MANIFEST)} declares ${name}, which is not installed. Run bun install.`
				);
			}
			const entry = path.join(directory, NODE_MODULES, name);
			const target = realpathSync.native(entry);
			if (directory !== member) ancestorLinks.push({ directory, name, target });
			if (!isInstalled(entry)) members.add(target);
		}
	}
	return { backend, members, ancestorLinks };
}

export function commonDirectory(directories: readonly string[], paths: typeof path = path): string {
	const [first, ...rest] = directories;
	if (first === undefined) throw new CodegenError('The closure holds no member.');
	let common = first;
	for (const directory of rest) {
		while (!isWithin(directory, common, paths)) {
			const parent = paths.dirname(common);
			if (parent === common) {
				throw new CodegenError(
					`${first} and ${directory} have no common directory. Members on different volumes cannot join one copy.`
				);
			}
			common = parent;
		}
	}
	return common;
}

function installedPackages(nodeModules: string): string[] {
	const names: string[] = [];
	for (const entry of readdirSync(nodeModules)) {
		if (entry.startsWith('.')) continue;
		if (!entry.startsWith('@')) {
			names.push(entry);
			continue;
		}
		const scope = path.join(nodeModules, entry);
		if (!statSync(scope).isDirectory()) continue;
		for (const child of readdirSync(scope)) {
			if (!child.startsWith('.')) names.push(`${entry}/${child}`);
		}
	}
	return names;
}

function linkPackage(target: string, destination: string): void {
	if (hasEntry(destination)) return;
	mkdirSync(path.dirname(destination), { recursive: true });
	symlinkSync(target, destination, 'junction');
}

function rebuildNodeModules(
	member: string,
	copy: string,
	linked: (target: string) => string,
	leftOut: ReadonlySet<string>,
	members: ReadonlySet<string>
): void {
	const nodeModules = path.join(member, NODE_MODULES);
	if (!existsSync(nodeModules)) return;
	for (const name of installedPackages(nodeModules)) {
		const entry = path.join(nodeModules, name);
		let target: string;
		try {
			target = realpathSync.native(entry);
		} catch {
			continue;
		}
		if (!statSync(target).isDirectory()) continue;
		if (!members.has(target) && !isInstalled(entry) && leftOut.has(name)) continue;
		linkPackage(linked(target), path.join(copy, NODE_MODULES, name));
	}
}

function devOnlyNames(member: string): Set<string> {
	const followed = new Set(declarations(member, MEMBER_SECTIONS).map(({ name }) => name));
	return new Set(
		declarations(member, ['devDependencies'])
			.map(({ name }) => name)
			.filter((name) => !followed.has(name))
	);
}

function holdsPackages(directory: string): boolean {
	const name = path.basename(directory);
	return (
		name === NODE_MODULES ||
		(name.startsWith('@') && path.basename(path.dirname(directory)) === NODE_MODULES)
	);
}

function assertPrivateLinks(parent: string, base: string): void {
	const own = realpathSync.native(parent);
	const visit = (directory: string) => {
		const packages = holdsPackages(directory);
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const child = path.join(directory, entry.name);
			if (entry.isDirectory()) visit(child);
			if (!entry.isSymbolicLink() || !packages) continue;
			let target: string;
			try {
				target = realpathSync.native(child);
			} catch {
				continue;
			}
			if (!isWithin(target, own) && !isInstalled(path.join(base, path.relative(parent, child)))) {
				throw new CodegenError(
					`${path.relative(parent, child).split(path.sep).join('/')} resolves to live source at ${target} outside the scratch copy. The copy links a live directory only when it is a member of the closure or when it holds files and the copy holds every one of them. A node_modules directory below it is never in the copy.`
				);
			}
		}
	};
	visit(parent);
}

function copyListedFile(source: string, destination: string, file: string): void {
	let stats;
	try {
		stats = lstatSync(source);
	} catch {
		return;
	}
	if (stats.isSymbolicLink()) {
		mkdirSync(path.dirname(destination), { recursive: true });
		symlinkSync(readlinkSync(source), destination);
	} else if (stats.isFile()) {
		mkdirSync(path.dirname(destination), { recursive: true });
		copyFileSync(source, destination);
	} else if (stats.isDirectory()) {
		throw new CodegenError(
			`${file} is a directory in the Git index, such as a submodule, and cannot be copied.`
		);
	}
}

export function prepareScratch(root: string): Scratch {
	const closure = backendClosure(root);
	const members = [...closure.members];
	const repository = members.find(
		(member) => member !== closure.backend && hasEntry(path.join(member, GIT_DIRECTORY))
	);
	if (repository !== undefined) {
		throw new CodegenError(
			`${repository} has a .git entry of its own. A repository or a submodule cannot join the copy of the backend.`
		);
	}
	const excluded = path.join(closure.backend, CONFECT_GENERATED_DIR);
	const listed = new Set(members.flatMap((member) => memberFiles(member, excluded)));
	assertRealWriteRoots(root);
	const base = commonDirectory([
		...members,
		...closure.ancestorLinks.map(({ directory }) => directory)
	]);
	const parent = mkdtempSync(path.join(tmpdir(), 'confect-codegen-'));
	const place = (live: string) => path.join(parent, path.relative(base, live));
	const linked = (target: string) =>
		closure.members.has(target) || holdsEvery(listed, target) ? place(target) : target;
	try {
		for (const file of listed) {
			copyListedFile(file, place(file), path.relative(closure.backend, file));
		}
		for (const member of members) {
			const leftOut = member === closure.backend ? new Set<string>() : devOnlyNames(member);
			rebuildNodeModules(member, place(member), linked, leftOut, closure.members);
		}
		for (const { directory, name, target } of closure.ancestorLinks) {
			if (closure.members.has(directory)) continue;
			linkPackage(linked(target), path.join(place(directory), NODE_MODULES, name));
		}
		assertPrivateLinks(parent, base);
		return { parent, backend: place(closure.backend) };
	} catch (error) {
		rmSync(parent, { recursive: true, force: true });
		throw error;
	}
}

export const confectCodegen: Codegen = (scratch, profile) => {
	const result = spawnSync(bunExecutable(), [path.join(scratch, CLI_ENTRY), 'codegen'], {
		cwd: scratch,
		encoding: 'utf8',
		env: { ...process.env, CAPABILITY_PROFILE: profile },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new CodegenError(
			`confect codegen exited with ${result.status ?? result.signal}:\n${result.stdout}${result.stderr}`
		);
	}
};

export function assertNoLegacySchema(root: string): void {
	if (existsSync(path.join(root, LEGACY_SCHEMA))) {
		throw new CodegenError(
			`${LEGACY_SCHEMA} is not supported by Confect 10.6.0. Declare one table per file in ${CONFECT_DIR}/tables/.`
		);
	}
}

function isInside(file: string, directory: string): boolean {
	return file.startsWith(`${directory}/`);
}

export function groupModules(root: string): Set<string> {
	const confect = path.join(root, CONFECT_DIR);
	const modules = new Set<string>();
	if (!existsSync(confect)) return modules;
	for (const entry of readdirSync(confect, { recursive: true, encoding: 'utf8' })) {
		const relative = entry.split(path.sep).join('/');
		if (!relative.endsWith(SPEC_SUFFIX)) continue;
		if (relative.split('/').some((segment) => SPEC_EXCLUDED_DIRECTORIES.has(segment))) continue;
		modules.add(`${CONVEX_DIR}/${relative.slice(0, -SPEC_SUFFIX.length)}.ts`);
	}
	return modules;
}

export function isGeneratedModule(source: string): boolean {
	return GENERATED_MODULE.test(source);
}

export function generatedModules(root: string): Set<string> {
	const modules = new Set<string>();
	const directory = path.join(root, CONVEX_DIR);
	if (!existsSync(directory)) return modules;
	for (const entry of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
		const file = `${CONVEX_DIR}/${entry.split(path.sep).join('/')}`;
		if (!file.endsWith('.ts') || isInside(file, CONVEX_GENERATED_DIR)) continue;
		const absolute = path.join(root, file);
		if (!lstatSync(absolute).isFile()) continue;
		if (isGeneratedModule(readFileSync(absolute, 'utf8'))) modules.add(file);
	}
	return modules;
}

type WriteContext = { groups: ReadonlySet<string>; generated: ReadonlySet<string> };

function isCliWrite(file: string, change: Change, context: WriteContext): boolean {
	if (isInside(file, CONFECT_GENERATED_DIR) || isInside(file, CONVEX_GENERATED_DIR)) return true;
	if (!isInside(file, CONVEX_DIR) || !file.endsWith('.ts') || file === CONVEX_CONFIG) return false;
	switch (change) {
		case 'created':
		case 'changed':
			return context.groups.has(file) || RESERVED_CONVEX_MODULES.has(file);
		case 'deleted':
			return context.generated.has(file) && !context.groups.has(file);
	}
}

export function writeSetViolations(
	before: Manifest,
	after: Manifest,
	context: WriteContext
): string[] {
	const violations: string[] = [];
	for (const file of manifestDifference(before, after)) {
		const change: Change = !before.has(file) ? 'created' : !after.has(file) ? 'deleted' : 'changed';
		if (!isCliWrite(file, change, context)) violations.push(`${change} ${file}`);
	}
	for (const file of [...context.groups].sort()) {
		if (!before.has(file) && !after.has(file)) violations.push(`missing ${file}`);
		const registration = `${CONFECT_GENERATED_DIR}/registeredFunctions/${file.slice(CONVEX_DIR.length + 1)}`;
		if (!after.has(registration)) violations.push(`missing ${registration}`);
	}
	return violations;
}

function scratchManifest({ parent, backend }: Scratch): Manifest {
	const entries = manifest(parent);
	const prefix = path.relative(parent, backend).split(path.sep).join('/');
	if (prefix === '') return entries;
	return new Map([...entries].map(([file, entry]) => [path.posix.relative(prefix, file), entry]));
}

export async function withScratchCodegen<T>(
	root: string,
	run: (scratch: string) => Promise<T> | T,
	options: ScratchOptions & { profile?: CapabilityProfile } = {}
): Promise<T> {
	assertNoLegacySchema(root);
	const scratch = prepareScratch(root);
	try {
		options.prepare?.(scratch.backend);
		assertRealWriteRoots(scratch.backend);
		const context = {
			groups: groupModules(scratch.backend),
			generated: generatedModules(scratch.backend)
		};
		const before = scratchManifest(scratch);
		(options.codegen ?? confectCodegen)(scratch.backend, options.profile ?? 'local');
		const violations = writeSetViolations(before, scratchManifest(scratch), context);
		if (violations.length > 0) {
			throw new CodegenError(
				`confect codegen wrote outside its write sets:\n${violations.map((line) => `  ${line}`).join('\n')}`
			);
		}
		return await run(scratch.backend);
	} finally {
		rmSync(scratch.parent, { recursive: true, force: true });
	}
}

function replaceFile(destination: string, contents: Buffer): void {
	const temporary = `${destination}.${process.pid}.codegen-tmp`;
	rmSync(temporary, { force: true });
	try {
		writeFileSync(temporary, contents, { flag: 'wx' });
		renameSync(temporary, destination);
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}

function syncDirectory(source: string, target: string, expected: Manifest): CodegenResult {
	const current = manifest(target);
	assertRegularFiles(current, target);
	const added: string[] = [];
	const changed: string[] = [];
	const removed: string[] = [];
	for (const file of current.keys()) {
		if (!expected.has(file)) {
			unlinkSync(path.join(target, file));
			removed.push(file);
		}
	}
	for (const [file, entry] of expected) {
		const previous = current.get(file);
		if (previous === entry) continue;
		const destination = path.join(target, file);
		mkdirSync(path.dirname(destination), { recursive: true });
		replaceFile(destination, readFileSync(path.join(source, file)));
		(previous === undefined ? added : changed).push(file);
	}
	removeEmptyDirectories(target);
	return { added, changed, removed };
}

function removeEmptyDirectories(directory: string): void {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const child = path.join(directory, entry.name);
		removeEmptyDirectories(child);
		if (readdirSync(child).length === 0) rmdirSync(child);
	}
}

export function applyWriteSets(scratch: string, root: string): CodegenResult {
	assertRealWriteRoots(root);
	assertRealDirectories(root, CONVEX_DIR);
	const context = { groups: groupModules(scratch), generated: generatedModules(root) };
	const generatedSource = path.join(scratch, CONFECT_GENERATED_DIR);
	const generatedExpected = manifest(generatedSource);
	assertRegularFiles(generatedExpected, generatedSource);
	const generatedTarget = path.join(root, CONFECT_GENERATED_DIR);
	mkdirSync(generatedTarget, { recursive: true });
	const generated = syncDirectory(generatedSource, generatedTarget, generatedExpected);
	const source = manifest(path.join(scratch, CONVEX_DIR));
	const target = manifest(path.join(root, CONVEX_DIR));
	const result = {
		added: generated.added.map((file) => `${CONFECT_GENERATED_DIR}/${file}`),
		changed: generated.changed.map((file) => `${CONFECT_GENERATED_DIR}/${file}`),
		removed: generated.removed.map((file) => `${CONFECT_GENERATED_DIR}/${file}`)
	};
	for (const file of manifestDifference(target, source)) {
		const relative = `${CONVEX_DIR}/${file}`;
		const change: Change = !target.has(file)
			? 'created'
			: !source.has(file)
				? 'deleted'
				: 'changed';
		if (!isCliWrite(relative, change, context)) continue;
		const destination = path.join(root, relative);
		if (change === 'deleted') {
			unlinkSync(destination);
			result.removed.push(relative);
			continue;
		}
		if (!source.get(file)?.startsWith(FILE_PREFIX)) {
			throw new CodegenError(`${relative} in the codegen output is not a regular file.`);
		}
		mkdirSync(path.dirname(destination), { recursive: true });
		replaceFile(destination, readFileSync(path.join(scratch, relative)));
		(change === 'created' ? result.added : result.changed).push(relative);
	}
	return result;
}

export function regenerate(
	root: string,
	options: GenerateOptions & { push?: Push } = {}
): Promise<CodegenResult> {
	(options.generateContent ?? generateAuthoredContent)();
	return withScratchCodegen(
		root,
		async (scratch) => {
			if (options.push && options.signal) await options.push(scratch, options.signal);
			return applyWriteSets(scratch, root);
		},
		{ codegen: options.codegen }
	);
}

export function confectPreflight(
	root: string,
	options: GenerateOptions = {}
): Promise<CodegenResult> {
	return withCheckoutLock(root, () => regenerate(root, options), {
		signal: options.signal,
		onWait: options.onWait
	});
}

async function main(): Promise<void> {
	const result = await confectPreflight(PROJECT_ROOT, {
		onWait: () => console.log('[confect] Waiting for the checkout lock.')
	});
	const changes = result.added.length + result.changed.length + result.removed.length;
	console.log(
		changes === 0
			? '[confect] Generated files are up to date.'
			: `[confect] ${result.added.length} added, ${result.changed.length} changed, ${result.removed.length} removed.`
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}
