import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import postcss from 'postcss';
import valueParser, { type Node as ValueNode } from 'postcss-value-parser';
import { parse as parseSvelte } from 'svelte/compiler';
import ts from 'typescript';
import {
	ALLOWED_EDGES,
	BASE_RULES,
	createMoveTable,
	EFFECT_LEAF_SET,
	FLAT_PATHS_WRITTEN_ANEW,
	isAllowedEdge,
	isRepositoryPath,
	PRODUCED_FILES,
	isStarterWorkspace,
	qualifiedSubject,
	ruleProblem,
	SHARED_EDGES,
	testSubjects,
	WORKSPACES,
	type ContentInput,
	type EdgePair,
	type LayoutExtension,
	type MoveRule,
	type MoveTable,
	type Owner,
	type ProductWorkspace,
	type StarterWorkspace
} from '../layout/v3';
import { loadModule } from './load-boundary';

export const EXTENSION_FILE = '.upstream-sync.layout.ts';

export const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function overlaps(a: string, b: string): boolean {
	return a === b || (a.endsWith('/') && b.startsWith(a)) || (b.endsWith('/') && a.startsWith(b));
}

const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const SHARED: readonly Owner[] = SHARED_EDGES;

function permissionCycle(workspaces: readonly ProductWorkspace[]): string[] | undefined {
	const next = new Map<Owner, Owner[]>(
		(Object.keys(ALLOWED_EDGES) as StarterWorkspace[]).map((owner) => [
			owner,
			[...ALLOWED_EDGES[owner]]
		])
	);
	for (const { owner, reaches, reachedBy } of workspaces) {
		next.set(owner, [...(next.get(owner) ?? []), ...reaches]);
		for (const reader of reachedBy) next.set(reader, [...(next.get(reader) ?? []), owner]);
	}
	const done = new Set<Owner>();
	const walk = (owner: Owner, path: readonly Owner[]): Owner[] | undefined => {
		if (path.includes(owner)) return [...path.slice(path.indexOf(owner)), owner];
		if (done.has(owner)) return undefined;
		for (const reached of next.get(owner) ?? []) {
			const cycle = walk(reached, [...path, owner]);
			if (cycle) return cycle;
		}
		done.add(owner);
		return undefined;
	};
	for (const owner of next.keys()) {
		const cycle = walk(owner, []);
		if (cycle) return cycle;
	}
	return undefined;
}

/** Why the product workspaces of an extension cannot stand beside the starter's. */
function workspaceRefusals(workspaces: readonly ProductWorkspace[]): string[] {
	const starterRoots = (Object.keys(WORKSPACES) as StarterWorkspace[])
		.filter((owner) => owner !== 'root')
		.map((owner) => WORKSPACES[owner].root);
	const starterNames: readonly string[] = Object.values(WORKSPACES).flatMap(({ name }) =>
		name ? [name] : []
	);
	const owners = workspaces.map(({ owner }) => owner);
	return workspaces.flatMap((workspace, index) => {
		const { owner, name, reaches, reachedBy } = workspace;
		const root: string = workspace.root;
		const earlier = workspaces.slice(0, index);
		const problems: string[] = [];
		if (owner === '' || isStarterWorkspace(owner) || earlier.some((other) => other.owner === owner))
			problems.push(`product workspace ${owner} reuses the name of another owner`);
		const overlap = (other: string) => other.startsWith(root) || root.startsWith(other);
		const starter = starterRoots.find(overlap);
		const product = earlier.find((other) => overlap(other.root));
		if (root === '' || !root.endsWith('/') || !isRepositoryPath(root))
			problems.push(
				`product workspace ${owner} has the root "${root}", which is no repository directory`
			);
		else if (starter)
			problems.push(`product workspace ${owner} at ${root} overlaps the starter root ${starter}`);
		else if (product)
			problems.push(
				`product workspace ${owner} at ${root} overlaps ${product.owner} at ${product.root}`
			);
		if (name.length > 214 || !PACKAGE_NAME.test(name))
			problems.push(
				`product workspace ${owner} has the package name "${name}", which is no package name`
			);
		else if (starterNames.includes(name) || earlier.some((other) => other.name === name))
			problems.push(`product workspace ${owner} reuses the package name ${name}`);
		for (const reached of reaches) {
			if (reached === 'root')
				problems.push(`product workspace ${owner} reaches root, which no workspace may read`);
			else if (!isStarterWorkspace(reached) && !owners.includes(reached))
				problems.push(`product workspace ${owner} reaches ${reached}, which no workspace declares`);
		}
		for (const reader of reachedBy) {
			if (!isStarterWorkspace(reader))
				problems.push(
					`product workspace ${owner} is reached by ${reader}, which is no starter workspace`
				);
			else if (reader === 'root')
				problems.push(
					`product workspace ${owner} is reached by root, which reads every owner already`
				);
			else if (SHARED.includes(reader))
				problems.push(
					`product workspace ${owner} is reached by ${reader}, which every owner reaches`
				);
		}
		return problems;
	});
}

/** Why an extension cannot join the base table: its workspaces first, then each of its rules. */
export function extensionRefusals(extension: LayoutExtension): string[] {
	const workspaces = extension.workspaces ?? [];
	const declared = workspaceRefusals(workspaces);
	if (declared.length) return declared;
	const cycle = permissionCycle(workspaces);
	if (cycle)
		return [`the permissions of the product workspaces form a cycle: ${cycle.join(' -> ')}`];
	const owners = new Set<Owner>(workspaces.map(({ owner }) => owner));
	const base = BASE_RULES.flatMap((rule) => ruleProblem(rule, workspaces) ?? []);
	const rules = extension.rules.flatMap((rule, index) => {
		const isFileUnder = (directory: MoveRule) =>
			!rule.from.endsWith('/') &&
			directory.from.endsWith('/') &&
			rule.from.startsWith(directory.from);
		const collision =
			BASE_RULES.find((other) => overlaps(other.from, rule.from) && !isFileUnder(other)) ??
			extension.rules.slice(0, index).find((other) => overlaps(other.from, rule.from));
		const problem = collision
			? `${rule.from} collides with the rule for ${collision.from}`
			: !isStarterWorkspace(rule.owner) && !owners.has(rule.owner)
				? `${rule.from} is owned by ${rule.owner}, which no workspace declares`
				: ruleProblem(rule, workspaces);
		return problem ? [problem] : [];
	});
	return [...base, ...rules];
}

function isMoveRule(value: unknown): value is MoveRule {
	if (typeof value !== 'object' || value === null) return false;
	const { from, to, owner } = value as Record<string, unknown>;
	return (
		typeof from === 'string' && (typeof to === 'string' || to === null) && typeof owner === 'string'
	);
}

function isEdgePair(value: unknown): value is EdgePair {
	return (
		Array.isArray(value) && value.length === 2 && value.every((end) => typeof end === 'string')
	);
}

function isContentInput(value: unknown): value is ContentInput {
	return (
		isEdgePair(value) &&
		value[0] !== '' &&
		value[1].endsWith('/') &&
		!value[1].startsWith('/') &&
		!value[1].split('/').includes('..')
	);
}

const isStrings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === 'string');

function isProductWorkspace(value: unknown): value is ProductWorkspace {
	if (typeof value !== 'object' || value === null) return false;
	const { owner, root, name, reaches, reachedBy } = value as Record<string, unknown>;
	return (
		typeof owner === 'string' &&
		typeof root === 'string' &&
		typeof name === 'string' &&
		isStrings(reaches) &&
		isStrings(reachedBy)
	);
}

function isLayoutExtension(value: unknown): value is LayoutExtension {
	const { rules, knownEdges, contentInputs, workspaces } = (value ?? {}) as {
		rules?: unknown;
		knownEdges?: unknown;
		contentInputs?: unknown;
		workspaces?: unknown;
	};
	return (
		Array.isArray(rules) &&
		rules.every(isMoveRule) &&
		(knownEdges === undefined || (Array.isArray(knownEdges) && knownEdges.every(isEdgePair))) &&
		(contentInputs === undefined ||
			(Array.isArray(contentInputs) && contentInputs.every(isContentInput))) &&
		(workspaces === undefined ||
			(Array.isArray(workspaces) && workspaces.every(isProductWorkspace)))
	);
}

export interface LoadedExtension {
	readonly refusals: readonly string[];
	readonly extension: Partial<LayoutExtension> | undefined;
}

/** The product's extension in `checkout` and the reasons it is refused, read without Git. */
export async function loadExtension(checkout: string): Promise<LoadedExtension> {
	const path = join(checkout, EXTENSION_FILE);
	if (!existsSync(path)) return { refusals: [], extension: undefined };
	const { default: extension } = await loadModule(pathToFileURL(path).href);
	if (!isLayoutExtension(extension)) {
		return {
			refusals: [
				`${EXTENSION_FILE} must export default { rules: { from, to, owner }[], knownEdges?: [from, to][], contentInputs?: [workspace, 'directory/'][], workspaces?: { owner, root, name, reaches, reachedBy }[] }`
			],
			extension: {}
		};
	}
	return { refusals: extensionRefusals(extension), extension };
}

export interface LoadedTable extends LoadedExtension {
	readonly table: MoveTable;
	/** The tracked paths the table was built with; every reader of the table reads these. */
	readonly tracked: readonly string[];
}

/**
 * The base table joined with the product's rules in `checkout`, built with the checkout's tracked
 * paths, or the base table and the reasons the extension is refused.
 */
export async function loadTable(checkout: string): Promise<LoadedTable> {
	const { refusals, extension } = await loadExtension(checkout);
	const tracked: readonly string[] = Object.freeze(trackedPaths(checkout));
	const accepted = refusals.length === 0 && extension?.rules ? extension : undefined;
	const table = createMoveTable(
		accepted ? [...BASE_RULES, ...(accepted.rules ?? [])] : BASE_RULES,
		{
			tracked,
			workspaces: accepted?.workspaces ?? []
		}
	);
	return { table, tracked, refusals, extension };
}

export const UPSTREAM_CONTEXT = 'SAAS_STARTER_UPSTREAM';
export const UPSTREAM_REPOSITORY = 'stickerdaniel/saas-starter';

export interface Skip {
	readonly skip: string;
}

export interface Ratchet extends LoadedTable {
	readonly totality: 'strict' | Skip;
	readonly knownEdges: readonly EdgePair[] | 'starter' | Skip;
}

export async function selectRatchet(
	checkout: string,
	env: NodeJS.ProcessEnv = process.env
): Promise<Ratchet> {
	const loaded = await loadTable(checkout);
	if (loaded.extension) {
		return {
			...loaded,
			totality: 'strict',
			knownEdges:
				loaded.extension.knownEdges ??
				(loaded.refusals.length
					? []
					: {
							skip: `${EXTENSION_FILE} has no knownEdges; list them with bun .agents/skills/upstream-sync/scripts/apply-layout.ts --edges`
						})
		};
	}
	if (env[UPSTREAM_CONTEXT] === '1' || env.GITHUB_REPOSITORY === UPSTREAM_REPOSITORY) {
		return { ...loaded, totality: 'strict', knownEdges: 'starter' };
	}
	const skip = {
		skip: `${EXTENSION_FILE} is absent and neither ${UPSTREAM_CONTEXT}=1 nor GITHUB_REPOSITORY=${UPSTREAM_REPOSITORY} is set, so the starter's table and known edges do not apply`
	};
	return { ...loaded, totality: skip, knownEdges: skip };
}

export interface TotalityReport {
	readonly unmapped: readonly string[];
	readonly sharedDestinations: ReadonlyArray<readonly [string, readonly string[]]>;
	readonly splitSets: readonly string[];
	/** Qualified tests that follow their subject into another owner: review lines, no failure. */
	readonly follows: readonly string[];
}

/**
 * Totality of `table` over `paths`: each path lands on exactly one destination, no two paths
 * share one, a test lands beside its subject and outlives no deleted subject, and the Effect leaf
 * set stays one directory of one owner. A test that a rule names exactly is placed apart on
 * purpose and is not compared with its subject.
 */
export function checkTotality(table: MoveTable, paths: readonly string[]): TotalityReport {
	const unmapped: string[] = [];
	const splitSets: string[] = [];
	const sources = new Map<string, string[]>();
	const homes = new Map<string, string>();
	const placements = new Map(paths.map((path) => [path, table.place(path)]));
	for (const path of paths) {
		const placement = placements.get(path);
		const apart = table.apart(path);
		if (apart.length) {
			splitSets.push(`${path} names subjects that land apart: ${apart.join(', ')}`);
		} else if (!placement) {
			unmapped.push(path);
		} else if (placement.to !== null) {
			sources.set(placement.to, [...(sources.get(placement.to) ?? []), path]);
			homes.set(path, `${placement.owner} ${posix.dirname(placement.to)}`);
		}
	}
	const tracked = new Set(paths);
	const byRule = createMoveTable(table.rules, { workspaces: table.workspaces });
	const follows: string[] = [];
	for (const path of paths) {
		const placement = placements.get(path);
		if (!placement?.to || placement.rule.from === path) continue;
		for (const subject of testSubjects(path)) {
			if (!tracked.has(subject)) continue;
			const deleted = placements.get(subject)?.to === null;
			if (deleted) splitSets.push(`${path} tests ${subject}, which the move deletes`);
			else if (homes.has(subject) && homes.get(subject) !== homes.get(path)) {
				splitSets.push(`${path} lands apart from ${subject}`);
			}
		}
		const qualified =
			placement.subject !== undefined && placement.subject === qualifiedSubject(path);
		if (qualified && byRule.place(path)?.owner !== placement.owner) {
			follows.push(`${path} follows ${placement.subject} into ${placement.owner}`);
		}
	}
	const leafHomes = new Set(EFFECT_LEAF_SET.flatMap((path) => homes.get(path) ?? []));
	if (leafHomes.size > 1) {
		splitSets.push(
			`The Effect leaf set lands in ${leafHomes.size} places: ${[...leafHomes].join(', ')}`
		);
	}
	const sharedDestinations = [...sources].filter(([, from]) => from.length > 1);
	return { unmapped, sharedDestinations, splitSets, follows };
}

export function trackedPaths(checkout: string): string[] {
	const result = spawnSync('git', ['ls-files', '-z'], { cwd: checkout, encoding: 'utf-8' });
	if (result.status !== 0) throw new Error(`git ls-files failed in ${checkout}: ${result.stderr}`);
	return result.stdout.split('\0').filter(Boolean);
}

export interface ImportEdge {
	readonly from: string;
	readonly line: number;
	readonly specifier: string;
	/** The tracked file the specifier resolves to, or the bare path when no tracked file matches. */
	readonly target: string;
	readonly kind: 'import' | 'kit' | 'path-read';
	readonly literalOffset: number;
}

const SCANNED = /\.(?:[cm]?[jt]s|[jt]sx|svelte)$/;
const KIT = /^(?:\$app\/|\$env\/|\$service-worker$|@sveltejs\/kit(?:\/|$))/;
const MODULE_CALLS = new Set([
	'require',
	'import.meta.resolve',
	'vi.mock',
	'vi.doMock',
	'vi.unmock',
	'vi.importActual',
	'vi.importMock'
]);
const PATH_CALLS = new Set(['join', 'resolve', 'path.join', 'path.resolve']);

export function aliasMap(checkout: string): Array<[string, string]> {
	const manifest: { imports?: Record<string, string> } = JSON.parse(
		readFileSync(join(checkout, 'package.json'), 'utf8')
	);
	const aliases: Array<[string, string]> = [['$lib/', 'src/lib/']];
	for (const [key, value] of Object.entries(manifest.imports ?? {})) {
		if (key.endsWith('/*') && value.endsWith('/*')) {
			aliases.push([key.slice(0, -1), posix.normalize(value.slice(0, -1))]);
		}
	}
	return aliases;
}

const CANDIDATE_SUFFIXES = [
	'',
	'.ts',
	'.svelte.ts',
	'.js',
	'.svelte',
	'.tsx',
	'.jsx',
	'.json',
	'/index.ts',
	'/index.tsx',
	'/index.js',
	'/index.jsx'
];
const RUNTIME_EXTENSION = /\.(?:[cm]?js|jsx)$/;
const TYPED_SOURCES = new Map([
	['.mjs', ['.mts']],
	['.cjs', ['.cts']],
	['.jsx', ['.tsx']]
]);

function resolveTracked(path: string, tracked: ReadonlySet<string>): string {
	if (tracked.has(path)) return path;
	const runtime = path.match(RUNTIME_EXTENSION)?.[0] ?? '';
	const base = path.slice(0, path.length - runtime.length);
	for (const suffix of TYPED_SOURCES.get(runtime) ?? CANDIDATE_SUFFIXES) {
		if (tracked.has(base + suffix)) return base + suffix;
	}
	return tracked.has(`${base}.d.ts`) ? `${base}.d.ts` : path;
}

export interface FileReference {
	readonly text: string;
	readonly line: number;
	readonly literalOffset: number;
	readonly kind: 'module' | 'path' | 'glob' | 'url' | 'style' | 'source';
	readonly typeOnly: boolean;
	readonly stylesheet: boolean;
}

type Block = { code: string; firstLine: number; offset: number };

function blockAt(text: string, start: number, end: number): Block {
	return {
		code: text.slice(start, end),
		firstLine: text.slice(0, start).split('\n').length - 1,
		offset: start
	};
}

function svelteBlocks(path: string, text: string): { scripts: Block[]; styles: Block[] } {
	const ast = parseSvelte(text, { modern: true, filename: path });
	const scripts = [ast.module, ast.instance]
		.flatMap((script) => (script ? [script] : []))
		.sort((a, b) => a.start - b.start)
		.map(({ start, end, attributes }) =>
			blockAt(
				text,
				text.indexOf('>', attributes.at(-1)?.end ?? start) + 1,
				text.lastIndexOf('</', end)
			)
		);
	const styles = ast.css ? [blockAt(text, ast.css.content.start, ast.css.content.end)] : [];
	return { scripts, styles };
}

const STYLESHEET = /\.css$/;
const STYLE_DIRECTIVES: ReadonlySet<string> = new Set([
	'import',
	'reference',
	'plugin',
	'config',
	'source'
]);

const significant = (nodes: readonly ValueNode[]) =>
	nodes.filter((node) => node.type !== 'space' && node.type !== 'comment');

function styleReferences(path: string, { code, firstLine, offset }: Block): FileReference[] {
	const found: FileReference[] = [];
	const add = (at: number, text: string, kind: FileReference['kind']) =>
		found.push({
			text,
			line: firstLine + code.slice(0, at).split('\n').length,
			literalOffset: offset + at,
			kind,
			typeOnly: false,
			stylesheet: true
		});
	const argumentOf = (node: ValueNode) => {
		if (node.type !== 'function') return undefined;
		const [argument] = significant(node.nodes);
		return argument?.type === 'string' || argument?.type === 'word' ? argument : undefined;
	};
	const urls = (nodes: readonly ValueNode[], at: number) =>
		valueParser.walk([...nodes], (node) => {
			if (node.type !== 'function' || node.value !== 'url') return;
			const argument = argumentOf(node);
			if (argument) add(at + argument.sourceIndex, argument.value, 'url');
			return false;
		});
	postcss.parse(code, { from: path }).walk((node) => {
		const start = node.source?.start?.offset ?? 0;
		if (node.type === 'decl') {
			urls(
				valueParser(node.value).nodes,
				start + node.prop.length + (node.raws.between?.length ?? 0)
			);
			return;
		}
		if (node.type !== 'atrule') return;
		const at = start + 1 + node.name.length + (node.raws.afterName?.length ?? 0);
		const params = valueParser(node.params).nodes;
		if (!STYLE_DIRECTIVES.has(node.name)) {
			urls(params, at);
			return;
		}
		const [first, second, ...rest] = significant(params);
		const negated = node.name === 'source' && first?.type === 'word' && first.value === 'not';
		const target = negated ? second : first;
		const kind = node.name === 'source' ? 'source' : 'style';
		if (target?.type === 'string') add(at + target.sourceIndex, target.value, kind);
		else if (node.name === 'import' && target?.type === 'function' && target.value === 'url') {
			const argument = argumentOf(target);
			if (argument) add(at + argument.sourceIndex, argument.value, kind);
		}
		if (node.name !== 'import') return;
		for (const option of negated ? rest : [second, ...rest]) {
			if (option?.type !== 'function' || option.value !== 'source') continue;
			const argument = argumentOf(option);
			if (argument?.type === 'string') add(at + argument.sourceIndex, argument.value, 'source');
		}
	});
	return found;
}

const isImportMetaGlob = (node: ts.Expression, source: ts.SourceFile) =>
	node.getText(source) === 'import.meta.glob';

/**
 * What a file names by a literal: module specifiers, the files it reads by path from
 * `import.meta.dirname`, glob patterns, URLs on `import.meta.url` and the directives of its
 * stylesheets. Code inside string literals is no reference.
 */
export function fileReferences(path: string, text: string): FileReference[] {
	if (STYLESHEET.test(path)) return styleReferences(path, blockAt(text, 0, text.length));
	const found: FileReference[] = [];
	const blocks = path.endsWith('.svelte')
		? svelteBlocks(path, text)
		: { scripts: [blockAt(text, 0, text.length)], styles: [] };
	for (const style of blocks.styles) found.push(...styleReferences(path, style));
	for (const { code, firstLine, offset } of blocks.scripts) {
		const scriptKind = path.endsWith('.tsx')
			? ts.ScriptKind.TSX
			: path.endsWith('.jsx')
				? ts.ScriptKind.JSX
				: ts.ScriptKind.TS;
		const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, false, scriptKind);
		const add = (
			node: ts.Node,
			literal: ts.Node,
			value: string,
			kind: FileReference['kind'],
			typeOnly = false
		) =>
			found.push({
				text: value,
				kind,
				typeOnly,
				stylesheet: false,
				line: firstLine + source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
				literalOffset: offset + literal.getStart(source)
			});
		const visit = (node: ts.Node): void => {
			if (
				(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
				node.moduleSpecifier &&
				ts.isStringLiteral(node.moduleSpecifier)
			) {
				const typeOnly = ts.isImportDeclaration(node)
					? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
					: node.isTypeOnly;
				add(node, node.moduleSpecifier, node.moduleSpecifier.text, 'module', typeOnly);
			} else if (
				ts.isImportTypeNode(node) &&
				ts.isLiteralTypeNode(node.argument) &&
				ts.isStringLiteral(node.argument.literal)
			) {
				add(node, node.argument.literal, node.argument.literal.text, 'module', true);
			} else if (ts.isCallExpression(node)) {
				const callee = node.expression.getText(source);
				const [first, ...rest] = node.arguments;
				if (
					(node.expression.kind === ts.SyntaxKind.ImportKeyword || MODULE_CALLS.has(callee)) &&
					first &&
					ts.isStringLiteralLike(first)
				) {
					add(node, first, first.text, 'module');
				} else if (
					PATH_CALLS.has(callee) &&
					first?.getText(source).replace(/!$/, '') === 'import.meta.dirname' &&
					rest.length > 0 &&
					rest.every(ts.isStringLiteralLike)
				) {
					add(node, first, posix.join(...rest.map((argument) => argument.text)), 'path');
				} else if (isImportMetaGlob(node.expression, source) && first) {
					const patterns = ts.isArrayLiteralExpression(first) ? first.elements : [first];
					for (const pattern of patterns) {
						if (ts.isStringLiteralLike(pattern)) add(node, pattern, pattern.text, 'glob');
					}
				}
			} else if (
				ts.isNewExpression(node) &&
				node.expression.getText(source) === 'URL' &&
				node.arguments?.length === 2 &&
				ts.isStringLiteralLike(node.arguments[0]!) &&
				node.arguments[1]!.getText(source) === 'import.meta.url'
			) {
				add(node, node.arguments[0]!, node.arguments[0]!.text, 'url');
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return found;
}

const ORDINARY_SEGMENT = /^[A-Za-z0-9._~@+-]{1,255}$/;
const DEVICE_STEM = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const PACKAGE_PART = /^[a-z0-9-][a-z0-9._-]*$/;
const EXTERNAL_URL = /^(?:[a-z]+:)?\/\//;
const PUBLIC_DIRECTORY = 'static/';
const ACCEPTED_FORMS =
	'accepted: an external URL, a data: URL, a #fragment, a /root path, a ./ or ../ path, or a package name for a directive';

const isOrdinary = (segment: string) =>
	ORDINARY_SEGMENT.test(segment) &&
	segment !== '.' &&
	segment !== '..' &&
	!segment.endsWith('.') &&
	!DEVICE_STEM.test(segment);

const isRelativeKey = (key: string) => {
	if (!key.startsWith('./') && !key.startsWith('../')) return false;
	const segments = key.split('/');
	return (
		isOrdinary(segments.at(-1) ?? '') &&
		segments
			.slice(0, -1)
			.every((segment) => segment === '.' || segment === '..' || isOrdinary(segment))
	);
};

function packageRequest(literal: string): { name: string; subpath: string } | undefined {
	const parts = literal.split('/');
	const scoped = parts[0]?.startsWith('@') ?? false;
	const nameParts = parts.slice(0, scoped ? 2 : 1);
	const subpath = parts.slice(nameParts.length);
	const name = nameParts.join('/');
	const valid =
		nameParts.length === (scoped ? 2 : 1) &&
		nameParts.every((part, index) =>
			PACKAGE_PART.test(scoped && index === 0 ? part.slice(1) : part)
		) &&
		subpath.every(isOrdinary) &&
		literal.length <= 214 &&
		!(scoped ? false : name === 'favicon.ico' || name === 'node_modules');
	return valid ? { name, subpath: subpath.join('/') } : undefined;
}

export type TargetForm = 'outside' | 'root' | 'relative' | 'package';

export interface StyleTarget {
	readonly file: string;
	readonly line: number;
	readonly literal: string;
	readonly form: TargetForm;
	readonly key: string;
	readonly suffix: string;
}

/** The form of a stylesheet target, or why the written spelling is no accepted target. */
export function classifyTarget(
	reference: Pick<FileReference, 'text' | 'kind'>
): { form: TargetForm; key: string; suffix: string } | string {
	const literal = reference.text;
	const cut = literal.search(/[?#]/);
	const [key, suffix] = cut < 0 ? [literal, ''] : [literal.slice(0, cut), literal.slice(cut)];
	const directive = reference.kind === 'style';
	if (directive ? /^https?:\/\//.test(literal) : EXTERNAL_URL.test(literal)) {
		return { form: 'outside', key: literal, suffix: '' };
	}
	if (!directive && (literal.startsWith('data:') || literal.startsWith('#'))) {
		return { form: 'outside', key: literal, suffix: '' };
	}
	if (!directive && key.startsWith('/')) {
		const segments = key.slice(1).split('/');
		return segments.every(isOrdinary) && !segments[0]!.startsWith('@')
			? { form: 'root', key, suffix }
			: `${literal} is no root path of ordinary segments (${ACCEPTED_FORMS})`;
	}
	if (key.startsWith('./') || key.startsWith('../')) {
		return isRelativeKey(key) && (!directive || suffix === '')
			? { form: 'relative', key, suffix }
			: `${literal} is no relative path of ordinary segments (${ACCEPTED_FORMS})`;
	}
	if (directive && packageRequest(literal)) return { form: 'package', key: literal, suffix: '' };
	return directive
		? `${literal} is no accepted directive target (${ACCEPTED_FORMS})`
		: `${literal} is a bare URL, which the tools read as relative. Write ./name for a relative stylesheet URL (${ACCEPTED_FORMS})`;
}

type Selection = { readonly file: string } | 'no file' | 'nothing of the tree';

interface TreeView {
	readonly files: ReadonlySet<string>;
	readonly manifests: ReadonlyMap<string, { readonly name?: unknown; readonly exports?: unknown }>;
}

function workspaceRootOf(view: TreeView, file: string): string {
	return [...view.manifests.keys()]
		.filter((root) => file.startsWith(root))
		.reduce((longest, root) => (root.length > longest.length ? root : longest), '');
}

function exportTarget(exports: unknown, key: string): string | undefined {
	const pick = (value: unknown): string | undefined => {
		if (typeof value === 'string') return value;
		if (typeof value !== 'object' || value === null) return undefined;
		const conditions = value as Record<string, unknown>;
		for (const condition of ['style', 'import', 'default']) {
			const found = pick(conditions[condition]);
			if (found !== undefined) return found;
		}
		return undefined;
	};
	if (
		typeof exports === 'string' ||
		(typeof exports === 'object' &&
			exports !== null &&
			!Object.keys(exports).some((entry) => entry.startsWith('.')))
	) {
		return key === '.' ? pick(exports) : undefined;
	}
	if (typeof exports !== 'object' || exports === null) return undefined;
	const entries = exports as Record<string, unknown>;
	if (key in entries) return pick(entries[key]);
	for (const [pattern, value] of Object.entries(entries)) {
		const [head = '', tail = ''] = pattern.split('*');
		if (!pattern.includes('*') || !key.startsWith(head) || !key.endsWith(tail)) continue;
		return pick(value)?.replaceAll('*', key.slice(head.length, key.length - tail.length));
	}
	return undefined;
}

function select(
	view: TreeView,
	file: string,
	target: Pick<StyleTarget, 'form' | 'key'>
): Selection {
	const found = (path: string): Selection => (view.files.has(path) ? { file: path } : 'no file');
	if (target.form === 'outside') return 'nothing of the tree';
	if (target.form === 'relative') {
		return found(posix.normalize(posix.join(posix.dirname(file), target.key)));
	}
	if (target.form === 'root') {
		const root = workspaceRootOf(view, file);
		const candidates = [
			`${root}${PUBLIC_DIRECTORY}${target.key.slice(1)}`,
			`${root}${target.key.slice(1)}`
		];
		const hit = candidates.find((candidate) => view.files.has(candidate));
		return hit === undefined ? 'no file' : { file: hit };
	}
	const request = packageRequest(target.key);
	const workspace = [...view.manifests].find(([, manifest]) => manifest.name === request?.name);
	if (!request || !workspace) return 'nothing of the tree';
	const [root, manifest] = workspace;
	const exported = exportTarget(manifest.exports, request.subpath ? `./${request.subpath}` : '.');
	return exported === undefined ? 'no file' : found(posix.normalize(posix.join(root, exported)));
}

const describeSelection = (selection: Selection) =>
	typeof selection === 'string' ? selection : selection.file;

const sameSelection = (a: Selection, b: Selection) =>
	typeof a === 'string' || typeof b === 'string' ? a === b : a.file === b.file;

export interface StyleRewrite {
	readonly file: string;
	readonly line: number;
	readonly literal: string;
	readonly next: string;
}

export interface SelectionReport {
	readonly refusals: readonly string[];
	readonly rewrites: readonly StyleRewrite[];
}

const STYLED = /\.(?:css|svelte)$/;

/**
 * Every stylesheet target of the tracked files that the move maps, read before any write. A target
 * that the text contract refuses, that selects an untracked file, or whose selection the move
 * changes is refused with its file, line and literal. A relative target gets the literal that
 * names the destination of its selection.
 */
export function stylesheetSelections(
	table: MoveTable,
	checkout: string,
	paths: readonly string[]
): SelectionReport {
	const manifestOf = (path: string) =>
		JSON.parse(readFileSync(join(checkout, path), 'utf8')) as { name?: unknown; exports?: unknown };
	const before: TreeView = {
		files: new Set(paths),
		manifests: new Map(
			paths
				.filter((path) => path === 'package.json' || path.endsWith('/package.json'))
				.map((path) => [path.slice(0, -'package.json'.length), manifestOf(path)])
		)
	};
	const destination = (path: string) => table.place(path)?.to;
	const after: TreeView = {
		files: new Set(paths.flatMap((path) => destination(path) ?? [])),
		manifests: new Map([
			...(Object.values(WORKSPACES).map(({ root, name }) => [root, { name }]) as Array<
				[string, { name: unknown }]
			>),
			...[...before.manifests].flatMap(([root, manifest]) => {
				const to = destination(`${root}package.json`);
				return to ? [[to.slice(0, -'package.json'.length), manifest] as const] : [];
			})
		])
	};
	const refusals: string[] = [];
	const rewrites: StyleRewrite[] = [];
	for (const file of paths) {
		const to = destination(file);
		if (!STYLED.test(file) || !to) continue;
		const absolute = join(checkout, file);
		if (!existsSync(absolute) || !lstatSync(absolute).isFile()) continue;
		for (const reference of fileReferences(file, readFileSync(absolute, 'utf8'))) {
			if (!reference.stylesheet || reference.kind === 'source') continue;
			const at = `${file}:${reference.line}: ${reference.text}`;
			const target = classifyTarget(reference);
			if (typeof target === 'string') {
				refusals.push(`${file}:${reference.line}: ${target}`);
				continue;
			}
			const old = select(before, file, target);
			if (old === 'no file' && target.form !== 'package') {
				const lexical =
					target.form === 'relative'
						? posix.normalize(posix.join(posix.dirname(file), target.key))
						: `${workspaceRootOf(before, file)}${target.key.slice(1)}`;
				if (existsSync(join(checkout, lexical))) {
					refusals.push(`${at} selects ${lexical}, which is not tracked`);
					continue;
				}
			}
			let next = reference.text;
			if (target.form === 'relative') {
				const named =
					typeof old === 'string'
						? posix.normalize(posix.join(posix.dirname(file), target.key))
						: old.file;
				const placed = destination(named) ?? named;
				const relative = posix.relative(posix.dirname(to), placed);
				next = `${relative.startsWith('.') ? '' : './'}${relative}${target.suffix}`;
			}
			const nextTarget = classifyTarget({ text: next, kind: reference.kind });
			const now = typeof nextTarget === 'string' ? 'no file' : select(after, to, nextTarget);
			const expected: Selection =
				typeof old === 'string' ? old : { file: destination(old.file) ?? old.file };
			if (!sameSelection(expected, now)) {
				refusals.push(
					`${at} selects ${describeSelection(old)} before the move and ${describeSelection(now)} after it as ${next}`
				);
				continue;
			}
			if (next !== reference.text)
				rewrites.push({ file, line: reference.line, literal: reference.text, next });
		}
	}
	return { refusals, rewrites };
}

/** Every import and path read of the scanned tracked files under `checkout`. */
export function readImportEdges(checkout: string, paths: readonly string[]): ImportEdge[] {
	const tracked = new Set([...paths, ...PRODUCED_FILES.flatMap(({ outputs }) => outputs)]);
	const aliases = aliasMap(checkout);
	const edges: ImportEdge[] = [];
	for (const from of paths) {
		if (!SCANNED.test(from)) continue;
		const absolute = join(checkout, from);
		if (!existsSync(absolute) || !lstatSync(absolute).isFile()) continue;
		const directory = posix.dirname(from);
		for (const { text: specifier, line, literalOffset, kind } of fileReferences(
			from,
			readFileSync(absolute, 'utf8')
		)) {
			if (kind !== 'module' && kind !== 'path') continue;
			if (kind === 'path') {
				const target = posix.join(directory, specifier);
				if (tracked.has(target))
					edges.push({ from, line, literalOffset, specifier, target, kind: 'path-read' });
				continue;
			}
			if (KIT.test(specifier)) {
				edges.push({ from, line, literalOffset, specifier, target: specifier, kind: 'kit' });
				continue;
			}
			const bare = specifier.split('?')[0]!;
			const alias = aliases.find(([prefix]) => bare.startsWith(prefix));
			const path = alias
				? alias[1] + bare.slice(alias[0].length)
				: bare.startsWith('.')
					? posix.join(directory, bare)
					: undefined;
			if (path === undefined || path.startsWith('../')) continue;
			edges.push({
				from,
				line,
				literalOffset,
				specifier,
				target: resolveTracked(path, tracked),
				kind: 'import'
			});
		}
	}
	return edges;
}

function installOwner(path: string): StarterWorkspace | undefined {
	return (Object.keys(WORKSPACES) as StarterWorkspace[]).find((workspace) =>
		path.startsWith(`${WORKSPACES[workspace].root}node_modules/`)
	);
}

/** Whether the dependency rule and the product's declared workspaces let `from` import `to`. */
function mayImport(workspaces: readonly ProductWorkspace[], from: Owner, to: Owner): boolean {
	const product = (owner: Owner) => workspaces.find((workspace) => workspace.owner === owner);
	const source = product(from);
	if (source) return to === from || SHARED.includes(to) || source.reaches.includes(to);
	const target = product(to);
	if (target)
		return from === 'root' || (isStarterWorkspace(from) && target.reachedBy.includes(from));
	return isStarterWorkspace(from) && isStarterWorkspace(to) && isAllowedEdge(from, to);
}

/**
 * The edges the dependency rule forbids under `table`. Kit belongs to the app. A relative path
 * into `node_modules` must still reach its own workspace's install after the move. An edge to a
 * path no rule covers is forbidden. A product workspace reaches what it declares in `reaches`, and
 * a starter workspace reaches it when the product names it in `reachedBy`.
 */
export function forbiddenEdges(table: MoveTable, edges: readonly ImportEdge[]): ImportEdge[] {
	return edges.filter((edge) => {
		const from = table.place(edge.from);
		if (!from) return false;
		if (edge.target.startsWith('node_modules/')) {
			if (from.to === null || !isStarterWorkspace(from.owner)) return false;
			const landing = posix.join(posix.dirname(from.to), edge.specifier.split('?')[0]!);
			return installOwner(landing) !== from.owner;
		}
		const to = edge.kind === 'kit' ? 'web' : table.place(edge.target)?.owner;
		if (to === undefined) return true;
		return !mayImport(table.workspaces, from.owner, to);
	});
}

const pairText = ([from, to]: EdgePair) => `${from} -> ${to}`;

export function forbiddenPairs(table: MoveTable, edges: readonly ImportEdge[]): EdgePair[] {
	const pairs = new Map<string, EdgePair>(
		forbiddenEdges(table, edges).map(({ from, target }) => [
			pairText([from, target]),
			[from, target]
		])
	);
	return [...pairs].sort(([a], [b]) => compareCodeUnits(a, b)).map(([, pair]) => pair);
}

export function compareEdges(
	found: readonly EdgePair[],
	known: readonly EdgePair[]
): { added: string[]; gone: string[] } {
	const foundText = new Set(found.map(pairText));
	const knownText = new Set(known.map(pairText));
	return {
		added: [...foundText].filter((pair) => !knownText.has(pair)),
		gone: [...knownText].filter((pair) => !foundText.has(pair))
	};
}

export interface SpecifierChange {
	readonly file: string;
	readonly specifier: string;
	readonly next: string;
}

function placeResolved(table: MoveTable, resolved: string, target: string): string | undefined {
	const placement = table.place(target);
	const to = placement?.to;
	if (!placement || !to) return undefined;
	const { rule } = placement;
	if (rule.to !== null && rule.from.endsWith('/') && resolved.startsWith(rule.from)) {
		return rule.to + resolved.slice(rule.from.length);
	}
	if (resolved === target) return to;
	const runtime = resolved.match(RUNTIME_EXTENSION)?.[0] ?? '';
	const named = resolved.slice(0, resolved.length - runtime.length);
	const omitted = target.slice(named.length);
	const dropped = [omitted, omitted.replace(/^\/index(?=\.)/, '')].find((suffix) =>
		to.endsWith(suffix)
	);
	return dropped === undefined ? to : to.slice(0, to.length - dropped.length) + runtime;
}

interface AliasEntry {
	readonly key: string;
	readonly root: string;
}

function servingEntry(
	prefix: string,
	path: string,
	next: string,
	workspaceRoot: string | undefined
): AliasEntry | undefined {
	const named = path.slice(prefix.length).split('/');
	const placed = next.split('/');
	let shared = 0;
	while (
		shared < Math.min(named.length, placed.length) &&
		named.at(-1 - shared) === placed.at(-1 - shared)
	) {
		shared += 1;
	}
	const directory = (parts: readonly string[]) =>
		parts
			.slice(0, parts.length - shared)
			.map((part) => `${part}/`)
			.join('');
	if (directory(placed) === workspaceRoot) shared = Math.max(0, shared - 1);
	if (shared === 0) return undefined;
	return { key: prefix + directory(named), root: directory(placed) };
}

interface AliasImport {
	readonly owner: string;
	readonly prefix: string | undefined;
	readonly path: string;
	readonly next: string;
}

/**
 * The one prefix entry each workspace's imports map keeps per alias after the move: the entry most
 * of the workspace's own imports through that alias agree on, and the shortest one among equals.
 */
function aliasEntries(imports: readonly AliasImport[]): Map<string, AliasEntry> {
	const votes = new Map<string, Map<string, { entry: AliasEntry; count: number }>>();
	for (const { owner, prefix, path, next } of imports) {
		if (prefix === undefined) continue;
		const workspaceRoot = isStarterWorkspace(owner)
			? WORKSPACES[owner].root || undefined
			: undefined;
		const entry = servingEntry(prefix, path, next, workspaceRoot);
		if (!entry) continue;
		const group = `${owner}\t${prefix}`;
		const candidates = votes.get(group) ?? new Map<string, { entry: AliasEntry; count: number }>();
		votes.set(group, candidates);
		const candidate = `${entry.key}\t${entry.root}`;
		candidates.set(candidate, { entry, count: (candidates.get(candidate)?.count ?? 0) + 1 });
	}
	return new Map(
		[...votes].map(([group, candidates]) => [
			group,
			[...candidates.values()].sort(
				(a, b) =>
					b.count - a.count ||
					a.entry.key.length - b.entry.key.length ||
					compareCodeUnits(a.entry.root, b.entry.root) ||
					compareCodeUnits(a.entry.key, b.entry.key)
			)[0]!.entry
		])
	);
}

function specifierMoves(
	table: MoveTable,
	edges: readonly ImportEdge[],
	aliases: ReadonlyArray<readonly [string, string]>
) {
	return edges.flatMap((edge) => {
		if (edge.kind !== 'import' || edge.target.startsWith('node_modules/')) return [];
		const from = table.place(edge.from);
		const to = table.place(edge.target);
		if (!from?.to || !to) return [];
		const [path = '', query = ''] = edge.specifier.split(/(?=\?)/);
		const alias = aliases.find(([prefix]) => path.startsWith(prefix));
		const resolved = alias
			? alias[1] + path.slice(alias[0].length)
			: posix.join(posix.dirname(edge.from), path);
		const next = placeResolved(table, resolved, edge.target);
		if (next === undefined) return [];
		const physical = from.owner === 'root';
		const target =
			physical || from.owner === to.owner
				? undefined
				: isStarterWorkspace(to.owner)
					? WORKSPACES[to.owner]
					: table.workspaces.find((workspace) => workspace.owner === to.owner);
		const exported =
			target === undefined || target.name === null || !to.to
				? undefined
				: `${target.name}/${to.to.slice(target.root.length)}`;
		return [
			{
				file: from.to,
				owner: from.owner,
				specifier: edge.specifier,
				path,
				query,
				next,
				exported,
				aliased: alias !== undefined,
				prefix: from.owner === to.owner && !physical ? alias?.[0] : undefined
			}
		];
	});
}

export interface AliasImportEntry {
	readonly owner: string;
	readonly prefix: string;
	readonly key: string;
	readonly root: string;
}

export function aliasImportEntries(
	table: MoveTable,
	edges: readonly ImportEdge[],
	aliases: ReadonlyArray<readonly [string, string]>
): AliasImportEntry[] {
	return [...aliasEntries(specifierMoves(table, edges, aliases))]
		.map(([group, entry]) => {
			const [owner = '', prefix = ''] = group.split('\t');
			return { owner, prefix, ...entry };
		})
		.sort((a, b) => compareCodeUnits(a.owner, b.owner) || compareCodeUnits(a.prefix, b.prefix));
}

/**
 * The import specifiers the move breaks, with their replacements. Inside one workspace a relative
 * specifier gets the relative path between the new places. An alias stays while the one prefix
 * entry its workspace keeps for it still reaches the target, and gets the relative path otherwise.
 * An imports map reaches no other workspace, so an alias into one never stays.
 * Across workspaces a specifier becomes the package name and the target's path below the package's
 * exported directory, with the file's own name and extension. A root file runs before any install,
 * so it gets a relative path to every target.
 */
export function plannedSpecifiers(
	table: MoveTable,
	edges: readonly ImportEdge[],
	aliases: ReadonlyArray<readonly [string, string]>
): SpecifierChange[] {
	const moves = specifierMoves(table, edges, aliases);
	const entries = aliasEntries(moves);
	return moves.flatMap(
		({ file, owner, specifier, path, query, next, exported, aliased, prefix }) => {
			if (exported !== undefined) return [{ file, specifier, next: `${exported}${query}` }];
			const entry = prefix === undefined ? undefined : entries.get(`${owner}\t${prefix}`);
			const kept = aliased
				? entry !== undefined &&
					path.startsWith(entry.key) &&
					entry.root + path.slice(entry.key.length) === next
				: posix.join(posix.dirname(file), path) === next;
			if (kept) return [];
			const relative = posix.relative(posix.dirname(file), next);
			return [
				{ file, specifier, next: `${relative.startsWith('.') ? '' : './'}${relative}${query}` }
			];
		}
	);
}

export async function main(args: readonly string[]) {
	const { values } = parseArgs({
		args: [...args],
		options: {
			check: { type: 'boolean', default: false },
			renames: { type: 'boolean', default: false },
			specifiers: { type: 'boolean', default: false },
			stragglers: { type: 'boolean', default: false },
			edges: { type: 'boolean', default: false }
		},
		strict: true
	});
	const modes = Object.entries(values).filter(([, on]) => on);
	if (modes.length !== 1) {
		console.error('Pass exactly one of --check, --renames, --specifiers, --stragglers, --edges.');
		process.exit(2);
	}
	const checkout = spawnSync('git', ['rev-parse', '--show-toplevel'], {
		encoding: 'utf-8'
	}).stdout.trim();
	const { table, refusals, tracked: paths } = await loadTable(checkout);
	if (refusals.length) {
		console.error(`${EXTENSION_FILE} is refused:`);
		for (const refusal of refusals) console.error(`  ${refusal}`);
		process.exit(1);
	}

	if (values.check || values.edges) {
		const report = checkTotality(table, paths);
		const log = values.check ? console.log : console.error;
		log(`${paths.length} tracked paths, ${report.unmapped.length} unmapped paths`);
		for (const path of report.unmapped) log(`  unmapped: ${path}`);
		for (const [to, from] of report.sharedDestinations)
			log(`  shared destination ${to}: ${from.join(', ')}`);
		for (const line of report.splitSets) log(`  ${line}`);
		for (const line of report.follows) log(`  ${line}`);
		if (values.edges) {
			for (const [from, to] of forbiddenPairs(table, readImportEdges(checkout, paths))) {
				console.log(`${from}\t${to}`);
			}
		}
		const { refusals } = values.check
			? stylesheetSelections(table, checkout, paths)
			: { refusals: [] };
		for (const refusal of refusals) log(`  stylesheet target ${refusal}`);
		const failures =
			report.unmapped.length +
			report.sharedDestinations.length +
			report.splitSets.length +
			refusals.length;
		process.exit(failures ? 1 : 0);
	}
	if (values.renames) {
		for (const path of paths) {
			const to = table.place(path)?.to;
			if (to !== path && to !== undefined) console.log(`${path}\t${to ?? '-'}`);
		}
		return;
	}
	if (values.specifiers) {
		for (const change of plannedSpecifiers(
			table,
			readImportEdges(checkout, paths),
			aliasMap(checkout)
		)) {
			console.log(`${change.file}\t${change.specifier}\t${change.next}`);
		}
		return;
	}
	const stragglers = paths.filter((path) => {
		const to = table.place(path)?.to;
		return to !== undefined && to !== path && !FLAT_PATHS_WRITTEN_ANEW.includes(path);
	});
	for (const path of stragglers) console.log(path);
	process.exit(stragglers.length ? 1 : 0);
}
