#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, posix } from 'node:path';
import * as Graph from 'effect/Graph';
import ts from 'typescript';
import {
	ALLOWED_EDGES,
	isAllowedEdge,
	SHARED_EDGES,
	WORKSPACES,
	workspaceAt,
	type ContentInput,
	type StarterWorkspace
} from '../.agents/skills/upstream-sync/layout/v3.ts';
import {
	compareCodeUnits,
	classifyTarget,
	fileReferences,
	loadExtension,
	type FileReference
} from '../.agents/skills/upstream-sync/scripts/layout-mapper.ts';
import { inPathSets, type WorkspaceRoot } from '../packages/tooling/src/path-sets.ts';

/** Directories outside a workspace whose files it reads as content. */
const CONTENT_INPUTS = {
	web: ['docs/']
} as const satisfies Partial<Record<StarterWorkspace, readonly string[]>>;

const SECTIONS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies'
] as const;
type Section = (typeof SECTIONS)[number];

export type Manifest = {
	readonly name?: string;
	readonly workspaces?: readonly string[];
	readonly imports?: Readonly<Record<string, unknown>>;
} & { readonly [S in Section]?: Readonly<Record<string, string>> };

export interface Workspace {
	readonly root: `${string}/`;
	readonly manifest: Manifest;
}

export interface Checkout {
	readonly manifest: Manifest;
	readonly workspaces: readonly Workspace[];
	readonly files: readonly string[];
	readonly text: (path: string) => string;
	readonly bunfigs: ReadonlyMap<WorkspaceRoot, unknown>;
	readonly membership: readonly string[];
	readonly contentInputs?: readonly ContentInput[];
}

export type Reference = Omit<FileReference, 'kind'> & {
	readonly kind: FileReference['kind'] | 'base';
};

export interface Source {
	readonly file: string;
	readonly workspace: Workspace;
	readonly references: readonly Reference[];
}

export const UNREAD = [
	'paths computed at run time',
	'a literal joined to the working directory or to a base other than the module',
	'Markdown and MDX',
	'JSON other than manifests, TypeScript project files and registry configs'
] as const;

export const RULE_8_UNREAD = [
	'an upward search for a marker such as .git or a lockfile',
	'another Git flag that names the checkout, such as --git-common-dir',
	'a path built from the working directory'
] as const;

const SHOW_TOPLEVEL = '--show-toplevel';
export const SHOW_TOPLEVEL_EXCEPTION = 'packages/tooling/src/git-context.ts';

export const REGISTRY_CONFIGS: readonly string[] = [
	'packages/emails/components.json',
	'packages/ui/components.json'
];

export interface Judged {
	readonly files: readonly string[];
	readonly problems: readonly string[];
}

const STARTERS = new Map<string, StarterWorkspace>(
	(Object.keys(WORKSPACES) as StarterWorkspace[]).flatMap((workspace) => {
		const name = WORKSPACES[workspace].name;
		return name === null ? [] : [[name, workspace] as const];
	})
);
const READ = /\.(?:[cm]?[jt]s|[jt]sx|svelte|css)$/;
const PROJECT_FILE = /(?:^|\/)tsconfig[\w.-]*\.json$/;
const LOCAL = /^(?:file:|link:|\.{1,2}\/|\/)/;
const FRAMEWORK = /^(?:\$app\/|\$env\/|\$service-worker$)/;
const BUILTINS = new Set(builtinModules);
const TESTING = /^((?:@[^/]+\/)?[^/@][^/]*)\/testing\//;
const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const EXTERNAL = /^(?!file:)[a-z][a-z\d+.-]*:/i;
const FILESYSTEM_URL = /^(?:file:|\/)/i;
const MISSING_BY_DESIGN = new Set([
	'packages/backend/scripts/__fixtures__/convex-surface-broken/broken.ts\ta-package-that-does-not-exist'
]);
const GLOB = /[*?{[]/;

const nameOf = (workspace: Workspace) => workspace.manifest.name ?? workspace.root;

const dependenciesOf = (manifest: Manifest) =>
	SECTIONS.flatMap((section) =>
		Object.entries(manifest[section] ?? {}).map(([name, spec]) => ({ name, spec, section }))
	);

interface Declared {
	readonly key: string;
	readonly spec: string;
	readonly section: Section;
	readonly member: Workspace | undefined;
}

function declaredOf(checkout: Checkout, root: WorkspaceRoot, manifest: Manifest): Declared[] {
	const byName = new Map(checkout.workspaces.map((workspace) => [nameOf(workspace), workspace]));
	const byRoot = new Map(checkout.workspaces.map((workspace) => [workspace.root, workspace]));
	return dependenciesOf(manifest).map(({ name, spec, section }) => {
		if (!LOCAL.test(spec)) return { key: name, spec, section, member: byName.get(name) };
		const target = posix.join(root || '.', spec.replace(/^(?:file|link):/, ''));
		return { key: name, spec, section, member: byRoot.get(`${target.replace(/\/$/, '')}/`) };
	});
}

const declares = (workspace: Workspace, name: string) =>
	SECTIONS.some((section) => Object.hasOwn(workspace.manifest[section] ?? {}, name));

const typesPackage = (name: string) =>
	`@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`;

const holder = (workspaces: readonly Workspace[], path: string) =>
	workspaces.find((workspace) => `${path}/`.startsWith(workspace.root));

function memberProblems(checkout: Checkout): string[] {
	const owners = [
		{ label: 'the root manifest', root: '' as const, manifest: checkout.manifest },
		...checkout.workspaces.map((workspace) => ({
			label: nameOf(workspace),
			root: workspace.root,
			manifest: workspace.manifest
		}))
	];
	return [
		...checkout.membership,
		...owners.flatMap(({ label, root, manifest }) =>
			declaredOf(checkout, root, manifest).flatMap(({ key, spec, member }) => {
				if (member === undefined) {
					return spec.startsWith('workspace:') || STARTERS.has(key)
						? [`rule 4: ${label} declares ${key}, which is no workspace of this checkout`]
						: [];
				}
				return spec === 'workspace:*'
					? []
					: [`rule 4: ${label} declares ${key} as ${spec}, not as workspace:*`];
			})
		)
	];
}

function declaredGraph(checkout: Checkout, keep: (from: Workspace) => boolean) {
	const index = new Map<string, Graph.NodeIndex>();
	const graph = Graph.directed<string, Section>((mutable) => {
		for (const workspace of checkout.workspaces) {
			index.set(nameOf(workspace), Graph.addNode(mutable, nameOf(workspace)));
		}
		for (const workspace of checkout.workspaces.filter(keep)) {
			for (const { member, section } of declaredOf(checkout, workspace.root, workspace.manifest)) {
				if (member !== undefined) {
					Graph.addEdge(
						mutable,
						index.get(nameOf(workspace))!,
						index.get(nameOf(member))!,
						section
					);
				}
			}
		}
	});
	return { graph, index };
}

const ALLOWED = (() => {
	const index = new Map<StarterWorkspace, Graph.NodeIndex>();
	const graph = Graph.directed<StarterWorkspace, null>((mutable) => {
		for (const workspace of Object.keys(ALLOWED_EDGES) as StarterWorkspace[]) {
			index.set(workspace, Graph.addNode(mutable, workspace));
		}
		for (const [from, targets] of Object.entries(ALLOWED_EDGES) as Array<
			[StarterWorkspace, readonly StarterWorkspace[]]
		>) {
			for (const to of [...targets, ...SHARED_EDGES]) {
				Graph.addEdge(mutable, index.get(from)!, index.get(to)!, null);
			}
		}
	});
	return (from: StarterWorkspace) =>
		new Set(Graph.values(Graph.bfs(graph, { start: [index.get(from)!] })));
})();

function edgeProblems(checkout: Checkout): string[] {
	const members = new Set(checkout.workspaces.map(nameOf));
	const starterOf = (name: string) => (members.has(name) ? STARTERS.get(name) : undefined);
	const shared: readonly StarterWorkspace[] = SHARED_EDGES;
	const problems: string[] = [];
	for (const workspace of checkout.workspaces) {
		const from = starterOf(nameOf(workspace));
		for (const { member, section } of declaredOf(checkout, workspace.root, workspace.manifest)) {
			const name = member === undefined ? undefined : nameOf(member);
			const to = name === undefined ? undefined : starterOf(name);
			if (to === undefined) continue;
			const development = shared.includes(to) && section !== 'devDependencies';
			if (from === undefined) {
				if (development) {
					problems.push(
						`rule 1: ${nameOf(workspace)} -> ${name} is for development only and sits in ${section}`
					);
				}
				continue;
			}
			if (to === from || !isAllowedEdge(from, to)) {
				problems.push(`rule 1: ${nameOf(workspace)} -> ${name} is no allowed edge`);
			} else if (
				!(ALLOWED_EDGES[from] as readonly StarterWorkspace[]).includes(to) &&
				section !== 'devDependencies'
			) {
				problems.push(
					`rule 1: ${nameOf(workspace)} -> ${name} is for development only and sits in ${section}`
				);
			}
		}
	}
	const products = declaredGraph(
		checkout,
		(workspace) => starterOf(nameOf(workspace)) === undefined
	);
	for (const workspace of checkout.workspaces) {
		const from = starterOf(nameOf(workspace));
		if (from === undefined) continue;
		const allowed = ALLOWED(from);
		for (const { member } of declaredOf(checkout, workspace.root, workspace.manifest)) {
			if (member === undefined || starterOf(nameOf(member)) !== undefined) continue;
			const product = nameOf(member);
			const walk = Graph.bfs(products.graph, { start: [products.index.get(product)!] });
			for (const reached of Graph.values(walk)) {
				const to = starterOf(reached);
				if (to !== undefined && to !== from && !allowed.has(to)) {
					problems.push(`rule 2: ${nameOf(workspace)} reaches ${reached} through ${product}`);
				}
			}
		}
	}
	const declared = declaredGraph(checkout, () => true);
	if (!Graph.isAcyclic(declared.graph)) {
		const names = new Map([...declared.index].map(([name, node]) => [node, name]));
		for (const { source, target } of Graph.values(Graph.edges(declared.graph))) {
			const back = new Set(Graph.indices(Graph.bfs(declared.graph, { start: [target] })));
			if (back.has(source)) {
				problems.push(`rule 3: ${names.get(source)} -> ${names.get(target)} closes a cycle`);
			}
		}
	}
	return problems;
}

type Alias =
	| { readonly path: string }
	| { readonly package: string }
	| { readonly none: string }
	| { readonly unread: string; readonly form: string };

const patternOrder = (a: string, b: string) =>
	b.indexOf('*') - a.indexOf('*') || b.length - a.length;

export function keyFor(
	keys: readonly string[],
	specifier: string
): { readonly key: string; readonly match: string | undefined } | undefined {
	if (!specifier.includes('*') && keys.includes(specifier))
		return { key: specifier, match: undefined };
	for (const key of keys.filter((entry) => entry.split('*').length === 2).sort(patternOrder)) {
		const [base, trailer] = key.split('*') as [string, string];
		if (
			specifier.startsWith(base) &&
			specifier !== base &&
			(trailer === '' || (specifier.endsWith(trailer) && specifier.length >= key.length))
		)
			return { key, match: specifier.slice(base.length, specifier.length - trailer.length) };
	}
	return undefined;
}

function targetAlias(
	workspace: Workspace,
	key: string,
	value: unknown,
	match: string | undefined
): Alias {
	if (value === null) return { none: key };
	if (typeof value !== 'string')
		return {
			unread: key,
			form: Array.isArray(value) ? 'array' : typeof value === 'object' ? 'conditional' : 'invalid'
		};
	const target = match === undefined ? value : value.replaceAll('*', match);
	if (target.startsWith('./') || target.startsWith('../'))
		return { path: posix.join(workspace.root, target) };
	if (target.startsWith('/') || URL.canParse(target))
		return { unread: key, form: 'absolute or URL' };
	return { package: target };
}

function aliasOf(workspace: Workspace, specifier: string): Alias | undefined {
	const imports = workspace.manifest.imports ?? {};
	const found = keyFor(Object.keys(imports), specifier);
	if (found !== undefined)
		return targetAlias(workspace, found.key, imports[found.key], found.match);
	if (declares(workspace, '@sveltejs/kit') && /^\$lib(?:\/|$)/.test(specifier)) {
		return { path: posix.join(workspace.root, 'src/lib', specifier.slice('$lib'.length)) };
	}
	return undefined;
}

function unreadAlias(source: Source, reference: Reference): string | undefined {
	if (reference.kind !== 'module' && reference.kind !== 'style') return undefined;
	const alias = aliasOf(source.workspace, reference.text.split('?')[0]!);
	if (alias === undefined || !('unread' in alias)) return undefined;
	const manifest =
		source.workspace.root === '/' ? 'package.json' : `${source.workspace.root}package.json`;
	return `${source.file}:${reference.line} names ${reference.text} through the imports entry ${alias.unread} of ${manifest}, whose ${alias.form} target`;
}

function aliasTarget(workspace: Workspace, specifier: string): string | undefined {
	const alias = aliasOf(workspace, specifier);
	return alias !== undefined && 'path' in alias ? alias.path : undefined;
}

function resolvedSpecifier(workspace: Workspace, specifier: string): string {
	const alias = aliasOf(workspace, specifier.split('?')[0]!);
	return alias !== undefined && 'package' in alias ? alias.package : specifier;
}

const fixedPart = (pattern: string) => {
	const glob = pattern.search(GLOB);
	return glob === -1 ? pattern : pattern.slice(0, glob);
};

function pathOf(source: Source, reference: Reference): string | undefined {
	return targetOf(source, reference)?.replace(/(.)\/$/, '$1');
}

function targetOf({ file, workspace }: Source, { kind, text }: Reference): string | undefined {
	const directory = posix.dirname(file);
	const bare = text.split('?')[0]!.replace(/^!/, '');
	switch (kind) {
		case 'path':
		case 'base':
			return posix.join(directory, bare);
		case 'url':
			return SCHEME.test(bare) || bare.startsWith('/') ? undefined : posix.join(directory, bare);
		case 'glob':
			return bare.startsWith('/')
				? posix.join(workspace.root, fixedPart(bare))
				: posix.join(directory, fixedPart(bare));
		case 'source':
			return posix.join(directory, fixedPart(bare));
		case 'module':
		case 'style':
			return bare.startsWith('.') ? posix.join(directory, bare) : aliasTarget(workspace, bare);
	}
}

const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;

function reference(
	text: string,
	at: number,
	value: string,
	kind: Reference['kind'],
	typeOnly = false
): Reference {
	return {
		text: value,
		line: lineAt(text, at),
		literalOffset: at,
		kind,
		typeOnly,
		stylesheet: false
	};
}

const TEMPLATE_IMPORT = /\bimport\(\s*(['"`])([^'"`$]+)\1\s*\)/g;
const BLOCK = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g;

function projectReferences(file: string, text: string): Reference[] {
	const parsed: unknown = ts.parseConfigFileTextToJson(file, text).config;
	if (typeof parsed !== 'object' || parsed === null) return [];
	const config = parsed as {
		extends?: unknown;
		references?: unknown;
		compilerOptions?: { baseUrl?: unknown; paths?: unknown; types?: unknown };
	};
	const strings = (value: unknown): string[] =>
		(Array.isArray(value) ? value : [value]).filter(
			(entry): entry is string => typeof entry === 'string'
		);
	const at = (value: string) => Math.max(0, text.indexOf(JSON.stringify(value)));
	const options = config.compilerOptions ?? {};
	const base = typeof options.baseUrl === 'string' ? options.baseUrl : '.';
	const paths =
		typeof options.paths === 'object' && options.paths !== null
			? Object.values(options.paths).flatMap(strings)
			: [];
	const references = Array.isArray(config.references)
		? config.references.flatMap((entry: unknown) =>
				typeof entry === 'object' && entry !== null ? strings(Reflect.get(entry, 'path')) : []
			)
		: [];
	return [
		...strings(config.extends).map((value) =>
			reference(text, at(value), value, value.startsWith('.') ? 'base' : 'module')
		),
		...references.map((value) => reference(text, at(value), value, 'path')),
		...paths.map((value) => reference(text, at(value), posix.join(base, value), 'glob')),
		...strings(options.types).map((value) => reference(text, at(value), value, 'module', true))
	];
}

export function referencesOf(file: string, text: string): Reference[] {
	if (PROJECT_FILE.test(file)) return projectReferences(file, text);
	const found: Reference[] = fileReferences(file, text).filter((reference) => {
		if (reference.kind !== 'url') return true;
		if (!reference.stylesheet)
			return !(EXTERNAL.test(reference.text) || reference.text.startsWith('#'));
		const verdict = classifyTarget(reference);
		return typeof verdict === 'string' || verdict.form === 'relative';
	});
	if (file.endsWith('.svelte')) {
		const template = text.replace(BLOCK, (block) => block.replace(/[^\n]/g, ' '));
		for (const match of template.matchAll(TEMPLATE_IMPORT)) {
			found.push(reference(text, match.index, match[2]!, 'module'));
		}
	}
	return found;
}

const readable = (file: string) =>
	(READ.test(file) || PROJECT_FILE.test(file)) && !file.split('/').includes('node_modules');

export function sources(checkout: Checkout): Source[] {
	return checkout.files.flatMap((file) => {
		const workspace = holder(checkout.workspaces, file);
		if (!workspace || !readable(file)) return [];
		return [{ file, workspace, references: referencesOf(file, checkout.text(file)) }];
	});
}

function rootSources(checkout: Checkout): Source[] {
	const root: Workspace = { root: '/', manifest: checkout.manifest };
	return checkout.files.flatMap((file) =>
		holder(checkout.workspaces, file) ||
		!READ.test(file) ||
		file.split('/').includes('node_modules')
			? []
			: [{ file, workspace: root, references: referencesOf(file, checkout.text(file)) }]
	);
}

export function pathProblems(checkout: Checkout, read: readonly Source[]): Judged {
	const problems: string[] = [];
	for (const source of read) {
		const starter = STARTERS.get(nameOf(source.workspace));
		const inputs: readonly string[] = [
			...(starter && Object.hasOwn(CONTENT_INPUTS, starter)
				? CONTENT_INPUTS[starter as keyof typeof CONTENT_INPUTS]
				: []),
			...(checkout.contentInputs ?? []).flatMap(([workspace, directory]) =>
				workspace === nameOf(source.workspace) ? [directory] : []
			)
		];
		for (const reference of source.references) {
			if (
				(reference.kind === 'url' &&
					!reference.stylesheet &&
					FILESYSTEM_URL.test(reference.text)) ||
				(reference.kind === 'path' && reference.text.startsWith('/'))
			) {
				problems.push(
					`rule 5: ${source.file}:${reference.line} names ${reference.text}, a filesystem ${reference.kind === 'url' ? 'URL' : 'path'} that rule 5 does not resolve; write a path relative to the module`
				);
				continue;
			}
			const unread = unreadAlias(source, reference);
			if (unread !== undefined) {
				problems.push(`rule 5: ${unread} rules 5 and 6 do not read`);
				continue;
			}
			const target = pathOf(source, reference);
			if (target === undefined) continue;
			const within = `${target}/`;
			if (
				within.startsWith(source.workspace.root) ||
				inputs.some((input) => within.startsWith(input)) ||
				(reference.kind === 'base' &&
					!target.startsWith('../') &&
					holder(checkout.workspaces, target) === undefined)
			)
				continue;
			const owner = target.startsWith('../')
				? 'no directory of the checkout'
				: (holder(checkout.workspaces, target)?.manifest.name ?? 'the root');
			problems.push(
				`rule 5: ${source.file}:${reference.line} names ${reference.text}, which resolves to ${target} in ${owner}, outside ${nameOf(source.workspace)}`
			);
		}
	}
	return { files: read.map(({ file }) => file), problems };
}

export function pathReads(read: readonly Source[]): string[] {
	return read.flatMap((source) =>
		source.references.flatMap((reference) => {
			const target = pathOf(source, reference);
			return target === undefined
				? []
				: [`${source.file}:${reference.line}\t${reference.kind}\t${reference.text}\t${target}`];
		})
	);
}

function packageName(workspace: Workspace, specifier: string): string | undefined {
	const bare = resolvedSpecifier(workspace, specifier).split('?')[0]!;
	if (/^[./#]/.test(bare) || aliasTarget(workspace, bare) !== undefined) return undefined;
	if (/^(?:virtual|node|bun):/.test(bare) || bare === 'bun') return undefined;
	if (FRAMEWORK.test(bare) && declares(workspace, '@sveltejs/kit')) return undefined;
	if (bare === 'cloudflare:workers' && declares(workspace, '@varlock/cloudflare-integration'))
		return undefined;
	const segments = bare.split('/');
	const name = bare.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]!;
	return BUILTINS.has(name) ? undefined : name;
}

export function isPackageDirective(reference: Reference): boolean {
	if (reference.kind !== 'style') return false;
	const verdict = classifyTarget({ kind: reference.kind, text: reference.text });
	return typeof verdict !== 'string' && verdict.form === 'package';
}

export function targetProblems(read: readonly Source[]): string[] {
	return read.flatMap(({ file, references }) =>
		references.flatMap(({ kind, text, line, stylesheet }) => {
			if (!stylesheet || kind === 'source' || kind === 'base') return [];
			const verdict = classifyTarget({ kind, text });
			return typeof verdict === 'string' ? [`text contract: ${file}:${line}: ${verdict}`] : [];
		})
	);
}

export function packageProblems(read: readonly Source[]): Judged {
	const problems: string[] = [];
	for (const { file, workspace, references } of read) {
		for (const { kind, text, line, typeOnly } of references) {
			if (kind !== 'module' && kind !== 'style') continue;
			const name = packageName(workspace, text);
			if (
				name === undefined ||
				name === workspace.manifest.name ||
				MISSING_BY_DESIGN.has(`${file}\t${text}`) ||
				declares(workspace, name) ||
				(typeOnly && declares(workspace, typesPackage(name)))
			)
				continue;
			problems.push(
				`rule 6: ${file}:${line} imports ${text}, and ${nameOf(workspace)} declares no ${name}`
			);
		}
	}
	return { files: read.map(({ file }) => file), problems };
}

export function testingProblems(checkout: Checkout, read: readonly Source[]): string[] {
	const members = new Set(checkout.workspaces.map(nameOf));
	const tree = {
		layout: 'workspace',
		workspaces: checkout.workspaces.map(({ root }) => root)
	} as const;
	const root = new Set(rootSources(checkout));
	return [...read, ...root].flatMap((source) =>
		inPathSets(tree, source.file, ['tests'])
			? []
			: source.references.flatMap((reference) => {
					const { kind, text, line } = reference;
					if (kind !== 'module') return [];
					const unread = root.has(source) ? unreadAlias(source, reference) : undefined;
					if (unread !== undefined) return [`testing: ${unread} the testing rule does not read`];
					const name = [text, resolvedSpecifier(source.workspace, text)]
						.map((specifier) => TESTING.exec(specifier)?.[1])
						.find((found) => found !== undefined && members.has(found));
					return name === undefined
						? []
						: [`testing: ${source.file}:${line} imports ${text} outside a suite`];
				})
	);
}

export function bunfigProblems(checkout: Checkout): string[] {
	const roots: WorkspaceRoot[] = ['', ...checkout.workspaces.map(({ root }) => root)];
	return roots.flatMap((root) => {
		const path = `${root}bunfig.toml`;
		if (!checkout.bunfigs.has(root)) return [`rule 7: ${path} is missing`];
		const config = checkout.bunfigs.get(root);
		if (config instanceof Error) return [`rule 7: ${path} does not parse: ${config.message}`];
		const env =
			typeof config === 'object' && config !== null ? Reflect.get(config, 'env') : undefined;
		return env === false ? [] : [`rule 7: ${path} holds no env = false on its root object`];
	});
}

function field(value: unknown, key: string): unknown {
	return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

function registryAliases(parsed: unknown): Array<[string, string]> {
	const aliases = field(parsed, 'aliases');
	return typeof aliases === 'object' && aliases !== null
		? Object.entries(aliases).flatMap(([key, value]) =>
				typeof value === 'string' && /^\.\.?\//.test(value)
					? [[key, value] as [string, string]]
					: []
			)
		: [];
}

export function registryProblems(checkout: Checkout): string[] {
	const configs = checkout.files.filter((file) => posix.basename(file) === 'components.json');
	const problems = [
		...configs
			.filter((file) => !REGISTRY_CONFIGS.includes(file))
			.map(
				(file) => `registry: ${file} is a components.json outside ${REGISTRY_CONFIGS.join(' and ')}`
			),
		...REGISTRY_CONFIGS.filter((file) => !configs.includes(file)).map(
			(file) => `registry: ${file} is missing`
		)
	];
	for (const file of configs) {
		const parsed: unknown = JSON.parse(checkout.text(file));
		const from = workspaceAt(file);
		const css = field(field(parsed, 'tailwind'), 'css');
		if (typeof css === 'string') {
			const target = posix.join(posix.dirname(file), css);
			const to = workspaceAt(target);
			if (!isAllowedEdge(from, to))
				problems.push(
					`registry: ${file} names ${css}, a stylesheet of ${to}, over no allowed edge from ${from}`
				);
			if (!checkout.files.includes(target))
				problems.push(`registry: ${file} names ${css}, which the checkout does not hold`);
		} else problems.push(`registry: ${file} names no tailwind.css stylesheet`);
		for (const [key, alias] of registryAliases(parsed)) {
			const target = posix.join(posix.dirname(file), alias);
			const to = workspaceAt(target);
			if (!isAllowedEdge(from, to))
				problems.push(
					`registry: ${file} aliases ${key} to ${alias}, a directory of ${to}, over no allowed edge from ${from}`
				);
			if (!checkout.files.some((path) => path.startsWith(`${target}/`)))
				problems.push(
					`registry: ${file} aliases ${key} to ${alias}, which the checkout does not hold`
				);
		}
	}
	return problems;
}

export function toplevelProblems(checkout: Checkout): string[] {
	return checkout.files.flatMap((file) => {
		if (
			file === SHOW_TOPLEVEL_EXCEPTION ||
			!holder(checkout.workspaces, file) ||
			file.split('/').includes('node_modules')
		)
			return [];
		const text = checkout.text(file);
		const at = text.indexOf(SHOW_TOPLEVEL);
		return at === -1
			? []
			: [
					`rule 8: ${file}:${lineAt(text, at)} names ${SHOW_TOPLEVEL}; a workspace takes a directory outside it from its caller`
				];
	});
}

export function graphProblems(checkout: Checkout): Judged {
	const read = sources(checkout);
	const problems = [
		...memberProblems(checkout),
		...edgeProblems(checkout),
		...pathProblems(checkout, read).problems,
		...packageProblems(read).problems,
		...targetProblems(read),
		...testingProblems(checkout, read),
		...bunfigProblems(checkout),
		...toplevelProblems(checkout),
		...registryProblems(checkout)
	];
	return {
		files: read.map(({ file }) => file),
		problems: [...new Set(problems)].sort(compareCodeUnits)
	};
}

export function summary(checkout: Checkout, files: readonly string[]): string {
	return [
		`${checkout.workspaces.length} workspaces, ${files.length} files read`,
		'Rules 5 and 6 do not read:',
		...UNREAD.map((kind) => `- ${kind}`),
		`Rule 8 refuses the literal ${SHOW_TOPLEVEL} outside ${SHOW_TOPLEVEL_EXCEPTION} and does not read:`,
		...RULE_8_UNREAD.map((kind) => `- ${kind}`)
	].join('\n');
}

function gitFiles(directory: string): string[] {
	const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
		cwd: directory,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024
	});
	if (listed.status !== 0) throw new Error(`git ls-files failed in ${directory}: ${listed.stderr}`);
	return listed.stdout.split('\0');
}

const MEMBER_PARENTS = ['apps', 'packages'] as const;

function memberRoots(directory: string, patterns: readonly string[]) {
	const problems: string[] = [];
	const roots = new Set<string>();
	const children = (parent: string) =>
		existsSync(join(directory, parent))
			? readdirSync(join(directory, parent), { withFileTypes: true })
					.filter((entry) => entry.isDirectory())
					.map((entry) => `${parent}/${entry.name}`)
			: [];
	const hasManifest = (root: string) => existsSync(join(directory, root, 'package.json'));
	for (const pattern of patterns) {
		if (pattern.endsWith('/*')) {
			const matched = children(pattern.slice(0, -2));
			if (matched.length === 0)
				problems.push(`rule 4: the workspace pattern ${pattern} matches no directory`);
			for (const root of matched) if (hasManifest(root)) roots.add(root);
		} else if (hasManifest(pattern)) {
			roots.add(pattern);
		} else {
			problems.push(
				`rule 4: the workspace pattern ${pattern} names ${existsSync(join(directory, pattern)) ? 'a directory without a package.json' : 'no directory'}`
			);
		}
	}
	for (const root of MEMBER_PARENTS.flatMap(children)) {
		if (!roots.has(root) && hasManifest(root))
			problems.push(`rule 4: ${root} holds a package.json and matches no workspace pattern`);
	}
	return { roots: [...roots].sort(compareCodeUnits), problems };
}

export function readCheckout(directory: string, listed?: readonly string[]): Checkout {
	const isFile = (path: string) =>
		existsSync(join(directory, path)) && statSync(join(directory, path)).isFile();
	const absent = (listed ?? []).filter(
		(path) => path && !lstatSync(join(directory, path), { throwIfNoEntry: false })
	);
	if (absent.length)
		throw new Error(
			`The file list names paths that the checkout does not hold:\n${absent.join('\n')}`
		);
	const files = [...new Set(listed ?? gitFiles(directory))]
		.filter((path) => path && isFile(path))
		.sort(compareCodeUnits);
	const readManifest = (path: string): Manifest =>
		JSON.parse(readFileSync(join(directory, path), 'utf8'));
	const manifest = readManifest('package.json');
	const members = memberRoots(directory, manifest.workspaces ?? []);
	const workspaces = members.roots.map((root) => ({
		root: `${root}/` as const,
		manifest: readManifest(`${root}/package.json`)
	}));
	const bunfigs = new Map<WorkspaceRoot, unknown>();
	for (const root of ['', ...workspaces.map((workspace) => workspace.root)] as WorkspaceRoot[]) {
		const path = join(directory, root, 'bunfig.toml');
		if (!existsSync(path)) continue;
		try {
			bunfigs.set(root, Bun.TOML.parse(readFileSync(path, 'utf8')));
		} catch (error) {
			bunfigs.set(root, error instanceof Error ? error : new Error(String(error)));
		}
	}
	return {
		manifest,
		workspaces,
		files,
		text: (path) => readFileSync(join(directory, path), 'utf8'),
		bunfigs,
		membership: members.problems
	};
}

if (import.meta.main) {
	const listed = process.argv.includes('--files-from=-')
		? readFileSync(0, 'utf8').split('\0')
		: undefined;
	const root = join(import.meta.dirname, '..');
	const { extension, refusals } = await loadExtension(root);
	if (refusals.length) {
		for (const refusal of refusals) console.error(refusal);
		process.exit(1);
	}
	const checkout = { ...readCheckout(root, listed), contentInputs: extension?.contentInputs ?? [] };
	if (process.argv.includes('--reads')) {
		for (const row of pathReads(sources(checkout))) console.log(row);
		process.exit(0);
	}
	const { files, problems } = graphProblems(checkout);
	if (!process.argv.includes('--quiet')) console.log(summary(checkout, files));
	for (const problem of problems) console.error(problem);
	process.exit(problems.length ? 1 : 0);
}
