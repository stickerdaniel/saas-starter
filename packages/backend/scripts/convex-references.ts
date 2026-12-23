import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import typescript from 'typescript';

import type { ArgumentKeysColumn, KeyPresence } from '../confect/goldens';
import { ENTRY_EXTENSIONS, type Surface, type Visibility } from './convex-surface';

// Vite rewrites every use of an imported name into a read off the import
// object, and Vitest wraps a CommonJS package such as `typescript` in a Proxy
// for default interop. Under `import ts from 'typescript'`, each `ts.isX` in
// the syntax walks below runs a Proxy trap. The alias reads the Proxy once, at
// load, and still names the types.
import ts = typescript;

// App sources contribute direct and namespace-adapter references. Backend source,
// the functions directory and the helpers beside it, contributes scheduler targets
// because persisted runAfter/runAt jobs outlive the deployment that created them.
export type BackendPaths = {
	readonly convexRoot: string;
	readonly confectRoot: string;
	readonly convexApiModule: string;
	readonly confectRefsModule: string;
};

export function backendPaths(convexRoot: string): BackendPaths {
	const confectRoot = path.posix.join(path.posix.dirname(convexRoot), 'confect');
	return {
		convexRoot,
		confectRoot,
		convexApiModule: `${convexRoot}/_generated/api`,
		confectRefsModule: `${confectRoot}/_generated/refs`
	};
}

export function schedulerRoots(backend: BackendPaths): string[] {
	return [backend.convexRoot, backend.confectRoot];
}

function isBelow(file: string, root: string): boolean {
	return file.startsWith(`${root}/`);
}

export function isSchedulerModule(file: string, backend: BackendPaths): boolean {
	return schedulerRoots(backend).some((root) => isBelow(file, root));
}

export type Reference = { identifier: string; visibility: Visibility; file: string };
export type NamespaceReference = { prefix: string; visibility: Visibility; file: string };
type UnresolvedTarget = { file: string; line: number; expression: string };
type ScheduledTargets = {
	references: Reference[];
	unresolved: UnresolvedTarget[];
	unverifiedApiImports: UnresolvedTarget[];
};
export type ConsumerSource = { file: string; source: string };
export type ConsumerReferences = {
	references: Reference[];
	namespaces: NamespaceReference[];
	/** Function paths backend source names; each covers its exact function and everything below. */
	chains: NamespaceReference[];
	unresolved: UnresolvedTarget[];
	unsupported: UnsupportedReference[];
};

/** `api.users.viewer` -> `users:viewer`. */
export function identifiersIn(source: string, file: string): Reference[] {
	const found: Reference[] = [];
	// Convex's backend validates function names and module path segments as ASCII
	// alphanumerics plus underscores. Generated TypeScript types accept more names,
	// but `$` and Unicode exports cannot reach a deployed surface.
	const pattern = /\b(api|internal)\.((?:[A-Za-z0-9_]+\.)+[A-Za-z0-9_]+)/g;
	for (const match of source.matchAll(pattern)) {
		const parts = match[2]!.split('.');
		const fn = parts.pop()!;
		if (parts.length === 0) continue;
		found.push({
			identifier: `${parts.join('/')}:${fn}`,
			visibility: match[1] === 'api' ? 'public' : 'internal',
			file
		});
	}
	return found;
}

/** `(api as any).autumn` -> every function published below `autumn`. */
export function namespaceReferencesIn(source: string, file: string): NamespaceReference[] {
	const found: NamespaceReference[] = [];
	const pattern = /\((api|internal)\s+as\s+any\)\.((?:[A-Za-z0-9_]+\.)*[A-Za-z0-9_]+)/g;
	for (const match of source.matchAll(pattern)) {
		found.push({
			prefix: match[2]!.replaceAll('.', '/'),
			visibility: match[1] === 'api' ? 'public' : 'internal',
			file
		});
	}
	return found;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
	let current = expression;
	while (
		ts.isParenthesizedExpression(current) ||
		ts.isAsExpression(current) ||
		ts.isTypeAssertionExpression(current) ||
		ts.isSatisfiesExpression(current) ||
		ts.isNonNullExpression(current)
	) {
		current = current.expression;
	}
	return current;
}

type TargetRoot =
	| { kind: 'convex'; visibility: Visibility }
	| { kind: 'confectRefs' }
	| { kind: 'functionReference'; identifier: string }
	| { kind: 'apiModule' }
	| { kind: 'components' };
type TargetPath = { root: TargetRoot; segments: readonly string[] };

const PRIMITIVE_TYPES =
	ts.TypeFlags.BooleanLike |
	ts.TypeFlags.StringLike |
	ts.TypeFlags.NumberLike |
	ts.TypeFlags.BigIntLike |
	ts.TypeFlags.Null |
	ts.TypeFlags.Undefined |
	ts.TypeFlags.Void;
const SCHEDULING_METHODS: ReadonlySet<string> = new Set(['runAfter', 'runAt']);
const RESOLUTION_DEPTH = 32;

function convexRoot(name: string): TargetPath | null {
	if (name === 'api') return { root: { kind: 'convex', visibility: 'public' }, segments: [] };
	if (name === 'internal')
		return { root: { kind: 'convex', visibility: 'internal' }, segments: [] };
	return null;
}

function generatedRoot(name: string): TargetPath | null {
	return name === 'components' ? { root: { kind: 'components' }, segments: [] } : convexRoot(name);
}

function withMember({ root, segments }: TargetPath, member: string): TargetPath | null {
	return root.kind === 'apiModule'
		? generatedRoot(member)
		: { root, segments: [...segments, member] };
}

function functionIdentifier(segments: readonly string[]): string | null {
	return segments.length < 2 ? null : `${segments.slice(0, -1).join('/')}:${segments.at(-1)}`;
}

function referencesOf({ root, segments }: TargetPath, file: string): Reference[] | null {
	switch (root.kind) {
		case 'convex': {
			const identifier = functionIdentifier(segments);
			return identifier ? [{ identifier, visibility: root.visibility, file }] : null;
		}
		case 'confectRefs': {
			const [visibility, ...groupPath] = segments;
			if (visibility !== 'public' && visibility !== 'internal') return null;
			const identifier = functionIdentifier(groupPath);
			return identifier ? [{ identifier, visibility, file }] : null;
		}
		case 'apiModule':
		case 'components':
			return null;
		case 'functionReference':
			// makeFunctionReference does not encode visibility at runtime. Both candidates
			// stay here; the baseline surface keeps only the one actually published.
			return segments.length > 0
				? null
				: [
						{ identifier: root.identifier, visibility: 'public', file },
						{ identifier: root.identifier, visibility: 'internal', file }
					];
	}
}

function importsModule(file: string, specifier: string, module: string): boolean {
	if (!specifier.startsWith('.')) return false;
	const resolved = path.posix.join(path.posix.dirname(file), specifier);
	return resolved.replace(/\.[cm]?[jt]s$/, '') === module;
}

function isConstDeclaration(declaration: ts.VariableDeclaration): boolean {
	return (
		ts.isVariableDeclarationList(declaration.parent) &&
		(declaration.parent.flags & ts.NodeFlags.Const) !== 0
	);
}

function singleFileChecker(sourceFile: ts.SourceFile): ts.TypeChecker {
	const host: ts.CompilerHost = {
		getSourceFile: () => sourceFile,
		getDefaultLibFileName: () => 'lib.d.ts',
		writeFile: () => {},
		getCurrentDirectory: () => '',
		getCanonicalFileName: (fileName) => fileName,
		useCaseSensitiveFileNames: () => true,
		getNewLine: () => '\n',
		fileExists: (fileName) => fileName === sourceFile.fileName,
		readFile: () => undefined
	};
	return ts
		.createProgram({
			rootNames: [sourceFile.fileName],
			options: { allowJs: true, noLib: true, noResolve: true, types: [] },
			host
		})
		.getTypeChecker();
}

function memberName(expression: ts.Expression): string | undefined {
	if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
	if (
		ts.isElementAccessExpression(expression) &&
		ts.isStringLiteralLike(expression.argumentExpression)
	) {
		return expression.argumentExpression.text;
	}
	return undefined;
}

function isMakeFunctionReferenceCall(expression: ts.Expression): expression is ts.CallExpression {
	return (
		ts.isCallExpression(expression) &&
		ts.isIdentifier(expression.expression) &&
		expression.expression.text === 'makeFunctionReference'
	);
}

function isTopLevelDeclaration(declaration: ts.VariableDeclaration): boolean {
	return (
		ts.isVariableDeclarationList(declaration.parent) &&
		ts.isVariableStatement(declaration.parent.parent) &&
		ts.isSourceFile(declaration.parent.parent.parent)
	);
}

function staticName(name: ts.PropertyName | ts.BindingName): string | undefined {
	if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
	if (ts.isComputedPropertyName(name)) {
		const expression = unwrapExpression(name.expression);
		return ts.isStringLiteralLike(expression) ? expression.text : undefined;
	}
	return undefined;
}

function bindingKey(element: ts.BindingElement): string | undefined {
	return staticName(element.propertyName ?? element.name);
}

function scheduledCallResolver(sourceFile: ts.SourceFile, file: string, backend: BackendPaths) {
	let checker: ts.TypeChecker | undefined;

	const declarationOf = (identifier: ts.Identifier): ts.Declaration | undefined => {
		checker ??= singleFileChecker(sourceFile);
		const symbol =
			ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier
				? checker.getShorthandAssignmentValueSymbol(identifier.parent)
				: checker.getSymbolAtLocation(identifier);
		const declarations = symbol?.declarations ?? [];
		return declarations.length === 1 ? declarations[0] : undefined;
	};

	const importedPath = (
		declaration: ts.ImportDeclaration | ts.JSDocImportTag,
		name: string
	): TargetPath | null => {
		if (!ts.isStringLiteral(declaration.moduleSpecifier)) return null;
		const specifier = declaration.moduleSpecifier.text;
		if (name === 'default') {
			return importsModule(file, specifier, backend.confectRefsModule)
				? { root: { kind: 'confectRefs' }, segments: [] }
				: null;
		}
		return importsModule(file, specifier, backend.convexApiModule) ? generatedRoot(name) : null;
	};

	const bindingPath = (element: ts.BindingElement, depth: number): TargetPath | null => {
		if (element.dotDotDotToken || element.initializer) return null;
		if (!ts.isObjectBindingPattern(element.parent)) return null;
		const key = bindingKey(element);
		if (key === undefined) return null;
		const owner = element.parent.parent;
		const base = ts.isBindingElement(owner)
			? bindingPath(owner, depth + 1)
			: ts.isVariableDeclaration(owner) && isConstDeclaration(owner) && owner.initializer
				? resolve(owner.initializer, depth + 1)
				: null;
		return base && withMember(base, key);
	};

	const declarationPath = (identifier: ts.Identifier, depth: number): TargetPath | null => {
		const declaration = declarationOf(identifier);
		if (!declaration) return null;
		if (ts.isImportClause(declaration)) return importedPath(declaration.parent, 'default');
		if (ts.isNamespaceImport(declaration)) {
			const { moduleSpecifier } = declaration.parent.parent;
			return ts.isStringLiteral(moduleSpecifier) &&
				importsModule(file, moduleSpecifier.text, backend.convexApiModule)
				? { root: { kind: 'apiModule' }, segments: [] }
				: null;
		}
		if (ts.isImportSpecifier(declaration)) {
			return importedPath(
				declaration.parent.parent.parent,
				(declaration.propertyName ?? declaration.name).text
			);
		}
		if (ts.isVariableDeclaration(declaration)) {
			if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return null;
			const followed =
				isConstDeclaration(declaration) ||
				(isTopLevelDeclaration(declaration) &&
					isMakeFunctionReferenceCall(unwrapExpression(declaration.initializer)));
			return followed ? resolve(declaration.initializer, depth + 1) : null;
		}
		if (ts.isBindingElement(declaration)) return bindingPath(declaration, depth + 1);
		return null;
	};

	const resolve = (expression: ts.Expression, depth: number): TargetPath | null => {
		if (depth > RESOLUTION_DEPTH) return null;
		const current = unwrapExpression(expression);
		if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
			const member = memberName(current);
			if (member === undefined) return null;
			const base = resolve(current.expression, depth + 1);
			return base && withMember(base, member);
		}
		if (ts.isIdentifier(current)) return declarationPath(current, depth + 1);
		if (isMakeFunctionReferenceCall(current)) {
			const [identifier] = current.arguments;
			if (!identifier || !ts.isStringLiteralLike(identifier)) return null;
			if (!/^(?:[A-Za-z0-9_]+\/)*[A-Za-z0-9_]+:[A-Za-z0-9_]+$/.test(identifier.text)) return null;
			return { root: { kind: 'functionReference', identifier: identifier.text }, segments: [] };
		}
		return null;
	};

	const isSchedulingAlias = (identifier: ts.Identifier, depth = 0): boolean => {
		if (depth > RESOLUTION_DEPTH) return false;
		const declaration = declarationOf(identifier);
		if (!declaration) return false;
		if (ts.isVariableDeclaration(declaration)) {
			if (!isConstDeclaration(declaration) || !declaration.initializer) return false;
			const initializer = unwrapExpression(declaration.initializer);
			if (ts.isIdentifier(initializer)) return isSchedulingAlias(initializer, depth + 1);
			const member = memberName(initializer);
			return member !== undefined && SCHEDULING_METHODS.has(member);
		}
		if (ts.isBindingElement(declaration)) {
			const key = bindingKey(declaration);
			return key !== undefined && SCHEDULING_METHODS.has(key);
		}
		return false;
	};

	return {
		resolvePath: (expression: ts.Expression): TargetPath | null => resolve(expression, 0),
		bindingRoot: (element: ts.BindingElement): TargetRoot['kind'] | undefined =>
			bindingPath(element, 0)?.root.kind,
		isPrimitive: (expression: ts.Expression): boolean => {
			checker ??= singleFileChecker(sourceFile);
			const type = checker.getTypeAtLocation(expression);
			const primitive = ({ flags }: ts.Type) => (flags & PRIMITIVE_TYPES) !== 0;
			return type.isUnion() ? type.types.every(primitive) : primitive(type);
		},
		isSchedulingCallee: (callee: ts.Expression): boolean => {
			const current = unwrapExpression(callee);
			if (ts.isIdentifier(current)) {
				return SCHEDULING_METHODS.has(current.text) || isSchedulingAlias(current);
			}
			const member = memberName(current);
			return member !== undefined && SCHEDULING_METHODS.has(member);
		},
		resolveTarget: (target: ts.Expression): Reference[] | null => {
			const resolved = resolve(target, 0);
			return resolved && referencesOf(resolved, file);
		},
		importsApiRoot: (target: ts.Expression): boolean => {
			let current = unwrapExpression(target);
			while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
				current = unwrapExpression(current.expression);
			}
			if (!ts.isIdentifier(current)) return false;
			const declaration = declarationOf(current);
			return (
				declaration !== undefined &&
				ts.isImportSpecifier(declaration) &&
				convexRoot((declaration.propertyName ?? declaration.name).text) !== null
			);
		}
	};
}

export function scheduledIdentifiersIn(
	source: string,
	file: string,
	backend: BackendPaths
): ScheduledTargets {
	const references: Reference[] = [];
	const unresolved: UnresolvedTarget[] = [];
	const unverifiedApiImports: UnresolvedTarget[] = [];
	const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const { isSchedulingCallee, resolveTarget, importsApiRoot } = scheduledCallResolver(
		sourceFile,
		file,
		backend
	);
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && isSchedulingCallee(node.expression)) {
			const [, target] = node.arguments;
			const spread = node.arguments.slice(0, 2).some((argument) => ts.isSpreadElement(argument));
			if (target || spread) {
				const resolved = target && !spread ? resolveTarget(target) : null;
				if (resolved) references.push(...resolved);
				else {
					const subject = target ?? node;
					const entry = {
						file,
						line: sourceFile.getLineAndCharacterOfPosition(subject.getStart(sourceFile)).line + 1,
						expression: subject.getText(sourceFile).replace(/\s+/g, ' ')
					};
					unresolved.push(entry);
					if (target && !spread && importsApiRoot(target)) unverifiedApiImports.push(entry);
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sourceFile);
	return { references, unresolved, unverifiedApiImports };
}

export type UnsupportedReference = UnresolvedTarget & { form: UnsupportedForm };
type UnsupportedForm = 'computed key' | 'destructuring' | 'namespace value';
type BackendReferences = {
	chains: NamespaceReference[];
	unsupported: UnsupportedReference[];
};

// Segments that address a function path below any object: `refs.internal.*` and
// `refs.public.*` stay readable after `refs` itself is handed to a helper.
const VISIBILITY_SEGMENTS: ReadonlyMap<string, Visibility> = new Map([
	['internal', 'internal'],
	['public', 'public']
]);
const WRAPPERS = new Set([
	ts.SyntaxKind.ParenthesizedExpression,
	ts.SyntaxKind.AsExpression,
	ts.SyntaxKind.TypeAssertionExpression,
	ts.SyntaxKind.SatisfiesExpression,
	ts.SyntaxKind.NonNullExpression
]);

type NamedPath = { visibility: Visibility; rest: string[] };
type Chain = { root?: ts.Identifier; segments: string[]; computed?: ts.ElementAccessExpression };

function chainOf(expression: ts.Expression): Chain {
	const segments: string[] = [];
	let current = unwrapExpression(expression);
	while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
		if (
			ts.isElementAccessExpression(current) &&
			!ts.isStringLiteralLike(current.argumentExpression)
		) {
			const object = chainOf(current.expression);
			return object.computed ? object : { ...object, computed: current };
		}
		segments.unshift(memberName(current)!);
		current = unwrapExpression(current.expression);
	}
	return ts.isIdentifier(current) ? { root: current, segments } : { segments };
}

// The first segment that names a visibility, or a root identifier spelled like
// the generated api, and the path after it.
function visibilityPaths(chain: Chain): Array<NamedPath & { byName: boolean }> {
	const names = chain.root ? [chain.root.text, ...chain.segments] : chain.segments;
	const offset = chain.root ? 0 : 1;
	const found: Array<NamedPath & { byName: boolean }> = [];
	const index = names.findIndex((name, at) => at + offset > 0 && VISIBILITY_SEGMENTS.has(name));
	if (index >= 0) {
		const visibility = VISIBILITY_SEGMENTS.get(names[index]!)!;
		found.push({ visibility, rest: names.slice(index + 1), byName: false });
	}
	const [root, ...rest] = names;
	if (offset === 0 && (root === 'internal' || root === 'api')) {
		found.push({ visibility: root === 'api' ? 'public' : 'internal', rest, byName: true });
	}
	return found;
}

// A resolved path as the visibility and segments it addresses. The generated
// refs object itself addresses nothing until a visibility segment follows.
function namedPath({ root, segments }: TargetPath): NamedPath | null {
	if (root.kind === 'convex') return { visibility: root.visibility, rest: [...segments] };
	if (root.kind === 'functionReference' || root.kind === 'apiModule') return null;
	const [first, ...rest] = segments;
	const visibility = VISIBILITY_SEGMENTS.get(first ?? '');
	return visibility ? { visibility, rest } : null;
}

function functionReferencePaths({ root }: TargetPath): NamedPath[] {
	if (root.kind !== 'functionReference') return [];
	const rest = root.identifier.replace(':', '/').split('/');
	return [
		{ visibility: 'public', rest },
		{ visibility: 'internal', rest }
	];
}

const FUNCTION_ROOTS: ReadonlySet<TargetRoot['kind']> = new Set([
	'convex',
	'apiModule',
	'confectRefs'
]);

function outermost(node: ts.Expression): ts.Expression {
	let current: ts.Node = node;
	while (WRAPPERS.has(current.parent.kind)) current = current.parent;
	return current as ts.Expression;
}

function isReadAsValue(
	node: ts.Identifier | ts.PropertyAccessExpression | ts.ElementAccessExpression
) {
	const outer = outermost(node);
	const parent = outer.parent;
	if (
		(ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
		parent.expression === outer
	) {
		return false;
	}
	if (ts.isIdentifier(node)) {
		if (ts.isShorthandPropertyAssignment(parent)) return true;
		const named = parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
		if (named.name === node || named.propertyName === node) return false;
		if (ts.isQualifiedName(parent)) return false;
	}
	for (let ancestor: ts.Node = parent; !ts.isSourceFile(ancestor); ancestor = ancestor.parent) {
		if (
			ts.isTypeNode(ancestor) ||
			ts.isImportDeclaration(ancestor) ||
			ts.isExportDeclaration(ancestor)
		) {
			return false;
		}
	}
	return true;
}

function constInitializer(node: ts.Expression): boolean {
	const outer = outermost(node);
	return (
		ts.isVariableDeclaration(outer.parent) &&
		outer.parent.initializer === outer &&
		isConstDeclaration(outer.parent)
	);
}

/**
 * Every function path that backend source names, whoever calls it. A
 * running action or HTTP action resolves a nested call against the newly
 * deployed surface, so each path the old code mentions stays published. The
 * reading is conservative: a path an atomic query or mutation calls counts too,
 * and a chain counts as a namespace for everything below it. A form the
 * reading cannot see through is reported instead of dropped.
 */
export function backendReferencesIn(
	source: string,
	file: string,
	backend: BackendPaths
): BackendReferences {
	const found: BackendReferences = { chains: [], unsupported: [] };
	const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const { resolvePath, bindingRoot, isPrimitive } = scheduledCallResolver(
		sourceFile,
		file,
		backend
	);
	const report = (node: ts.Node, form: UnsupportedForm) =>
		found.unsupported.push({
			file,
			line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
			expression: node.getText(sourceFile).replace(/\s+/g, ' '),
			form
		});
	const addPath = (visibility: Visibility, segments: readonly string[]) => {
		if (segments.length > 0) found.chains.push({ prefix: segments.join('/'), visibility, file });
	};
	const isFunctionRoot = (expression: ts.Expression): boolean => {
		const path = resolvePath(expression);
		if (path) return FUNCTION_ROOTS.has(path.root.kind);
		return visibilityPaths(chainOf(expression)).some(({ byName }) => !byName);
	};

	const readExpression = (
		node: ts.Identifier | ts.PropertyAccessExpression | ts.ElementAccessExpression
	) => {
		const chain = chainOf(node);
		if (chain.computed) {
			const object = chain.computed.expression;
			if (isFunctionRoot(object)) report(chain.computed, 'computed key');
			return;
		}
		const path = resolvePath(node);
		if (path) {
			const named = namedPath(path);
			const bare = named?.rest.length === 0 || path.root.kind === 'apiModule';
			if (bare && !constInitializer(node)) report(node, 'namespace value');
			else if (named) addPath(named.visibility, named.rest);
			return;
		}
		for (const named of visibilityPaths(chain)) {
			if (named.rest.length === 0 && !named.byName && !isPrimitive(node))
				report(node, 'namespace value');
			else addPath(named.visibility, named.rest);
		}
	};

	const visit = (node: ts.Node): void => {
		if (
			(ts.isIdentifier(node) ||
				ts.isPropertyAccessExpression(node) ||
				ts.isElementAccessExpression(node)) &&
			isReadAsValue(node)
		) {
			readExpression(node);
		}
		if (ts.isCallExpression(node) && isMakeFunctionReferenceCall(node)) {
			const path = resolvePath(node);
			if (path)
				for (const named of functionReferencePaths(path)) addPath(named.visibility, named.rest);
		}
		if (
			ts.isBindingElement(node) &&
			ts.isObjectBindingPattern(node.parent) &&
			!node.dotDotDotToken
		) {
			const key = bindingKey(node);
			const owner = node.parent.parent;
			const source =
				ts.isVariableDeclaration(owner) && owner.initializer
					? resolvePath(owner.initializer)
					: null;
			const ownerRoot = ts.isBindingElement(owner) ? bindingRoot(owner) : source?.root.kind;
			const fromRoot = ownerRoot !== undefined && FUNCTION_ROOTS.has(ownerRoot);
			const followed = bindingRoot(node) !== undefined;
			if (key === undefined ? fromRoot : VISIBILITY_SEGMENTS.has(key) && !followed) {
				report(node, 'destructuring');
			}
		}
		if (
			ts.isBinaryExpression(node) &&
			node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
			ts.isObjectLiteralExpression(node.left)
		) {
			const source = resolvePath(node.right);
			const fromRoot = source !== null && FUNCTION_ROOTS.has(source.root.kind);
			for (const property of node.left.properties) {
				const key = property.name && staticName(property.name);
				const visibility =
					key !== undefined && VISIBILITY_SEGMENTS.has(key) && source?.root.kind !== 'components';
				if (key === undefined ? fromRoot : visibility) {
					report(property, 'destructuring');
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sourceFile);
	return found;
}

export function expandNamespaceReferences(
	namespaces: NamespaceReference[],
	surface: Surface
): Reference[] {
	const found: Reference[] = [];
	for (const namespace of namespaces) {
		const parts = namespace.prefix.split('/');
		const directIdentifier =
			parts.length < 2 ? null : `${parts.slice(0, -1).join('/')}:${parts.at(-1)}`;
		for (const [identifier, registration] of surface) {
			if (registration.visibility !== namespace.visibility) continue;
			if (
				identifier === directIdentifier ||
				identifier.startsWith(`${namespace.prefix}:`) ||
				identifier.startsWith(`${namespace.prefix}/`)
			) {
				found.push({ identifier, visibility: namespace.visibility, file: namespace.file });
			}
		}
	}
	return found;
}

// Any deployed source can hold a reference, so this stays wide: declarations
// and tests are out (tests run against the working tree, not production).
// Which of the referenced functions the backend actually published is the
// surface's answer, not this filter's.
export function isConsumerSource(line: string): boolean {
	if (/\.d\.[mc]?ts$/.test(line) || /\.(test|spec)\.[a-z]+$/.test(line)) return false;
	return line.endsWith('.svelte') || ENTRY_EXTENSIONS.some((extension) => line.endsWith(extension));
}

export function workingTreeSources(root: string): ConsumerSource[] {
	if (!existsSync(root)) return [];
	return readdirSync(root, { recursive: true, encoding: 'utf8' })
		.map((relative) => path.join(root, relative).split(path.sep).join('/'))
		.filter((file) => isConsumerSource(file) && statSync(file).isFile())
		.sort()
		.map((file) => ({ file, source: readFileSync(file, 'utf8') }));
}

export function workingTreeScheduledTargets(
	backend: BackendPaths
): Pick<ConsumerReferences, 'references' | 'unresolved'> {
	return consumerReferencesIn(
		schedulerRoots(backend).flatMap((root) => workingTreeSources(root)),
		backend
	);
}

/**
 * The modules Convex deploys from these sources, by the entry point rules of
 * convex 1.51 (`bundler/index.js`, `entryPoints`): a JS or TS file outside
 * `_generated` and outside a nested component directory, not `schema`, without
 * a leading dot or `#`, a space, or a second dot in its name, and for `.ts` and
 * `.tsx` with an import or export statement. `a/b.ts` is `a/b`.
 */
export function entryModules(sources: readonly ConsumerSource[], backend: BackendPaths): string[] {
	const root = `${backend.convexRoot}/`;
	const files = sources.map(({ file }) => file).filter((file) => file.startsWith(root));
	const empty = new Set(
		sources
			.filter(
				({ file, source }) => /\.tsx?$/.test(file) && !/^\s{0,100}(import|export)/m.test(source)
			)
			.map(({ file }) => file)
	);
	const components = files
		.filter((file) => file.endsWith('/convex.config.ts') && file !== `${root}convex.config.ts`)
		.map((file) => file.slice(0, -'convex.config.ts'.length));
	return files.flatMap((file) => {
		const relative = file.slice(root.length);
		const base = relative.slice(relative.lastIndexOf('/') + 1);
		const extension = ENTRY_EXTENSIONS.find((candidate) => base.endsWith(candidate));
		const deployed =
			extension !== undefined &&
			!relative.startsWith('_generated/') &&
			!/^[.#]/.test(base) &&
			!/^schema\.[jt]s$/.test(base) &&
			(base.match(/\./g) ?? []).length <= 1 &&
			!relative.includes(' ') &&
			!empty.has(file) &&
			!components.some((directory) => file.startsWith(directory));
		return deployed ? [relative.slice(0, -extension.length)] : [];
	});
}

export function consumerReferencesIn(
	sources: readonly ConsumerSource[],
	backend: BackendPaths
): ConsumerReferences {
	const references: Reference[] = [];
	const namespaces: NamespaceReference[] = [];
	const chains: NamespaceReference[] = [];
	const unresolved: UnresolvedTarget[] = [];
	const unsupported: UnsupportedReference[] = [];
	for (const { file, source } of sources) {
		if (isSchedulerModule(file, backend)) {
			const scheduled = scheduledIdentifiersIn(source, file, backend);
			const named = backendReferencesIn(source, file, backend);
			references.push(...scheduled.references);
			chains.push(...named.chains);
			unsupported.push(...named.unsupported);
			unresolved.push(
				...(isBelow(file, backend.confectRoot)
					? scheduled.unresolved
					: scheduled.unverifiedApiImports)
			);
			continue;
		}
		references.push(...identifiersIn(source, file));
		namespaces.push(...namespaceReferencesIn(source, file));
	}
	return { references, namespaces, chains, unresolved, unsupported };
}

/**
 * The identifiers the surface reader must account for when a branch of the
 * generated api lost its type: each direct reference, every export of a
 * namespace module, and for a backend chain the function it names and every
 * export of each existing module at or below it.
 */
export function protectedIdentifiersOf(
	consumers: Pick<ConsumerReferences, 'references' | 'namespaces' | 'chains'>,
	modules: readonly string[]
): Set<string> {
	return new Set([
		...consumers.references.map((ref) => ref.identifier),
		...consumers.namespaces.map(({ prefix }) => `${prefix}:*`),
		...consumers.chains.flatMap(({ prefix }) => [
			...[functionIdentifier(prefix.split('/'))].filter((identifier) => identifier !== null),
			...modules
				.filter((module) => module === prefix || module.startsWith(`${prefix}/`))
				.map((module) => `${module}:*`)
		])
	]);
}

// A reference only counts if the baseline actually delivered it the way the
// consumer asked (public through `api.`, internal through `internal.`): one
// that did not match was broken or noise already.
export function requiredReferences(
	consumers: Pick<ConsumerReferences, 'references' | 'namespaces' | 'chains'>,
	promised: Surface
): Reference[] {
	return [
		...consumers.references,
		...expandNamespaceReferences([...consumers.namespaces, ...consumers.chains], promised)
	].filter((ref) => promised.get(ref.identifier)?.visibility === ref.visibility);
}

export function brokenReferences(
	required: readonly Reference[],
	promised: Surface,
	available: Surface
): Reference[] {
	return required.filter((ref) => {
		const was = promised.get(ref.identifier)!;
		const now = available.get(ref.identifier);
		return !now || now.kind !== was.kind || now.visibility !== ref.visibility;
	});
}

export type ArgumentKeys = ReadonlyMap<string, KeyPresence>;
export type ArgumentRule = 'added-required' | 'removed-required';
export type BrokenArgument = { reference: Reference; key: string; rule: ArgumentRule };

function entriesOf(value: unknown): Array<[string, unknown]> | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? Object.entries(value)
		: null;
}

function isKeyPresence(entry: [string, unknown]): entry is [string, KeyPresence] {
	return entry[1] === 'required' || entry[1] === 'optional';
}

export function argumentKeysIn(golden: {
	readonly columns?: unknown;
	readonly modules?: unknown;
}): Map<string, ArgumentKeys> {
	const name: ArgumentKeysColumn = 'args keys';
	const column = Array.isArray(golden.columns) ? golden.columns.indexOf(name) : -1;
	const keys = new Map<string, ArgumentKeys>();
	if (column === -1) return keys;
	for (const [module, functions] of entriesOf(golden.modules) ?? []) {
		for (const [fn, row] of entriesOf(functions) ?? []) {
			const entries = Array.isArray(row) ? entriesOf(row[column]) : null;
			if (entries?.every(isKeyPresence)) keys.set(`${module}:${fn}`, new Map(entries));
		}
	}
	return keys;
}

export function brokenArguments(
	required: readonly Reference[],
	promised: ReadonlyMap<string, ArgumentKeys>,
	available: ReadonlyMap<string, ArgumentKeys>
): BrokenArgument[] {
	return required.flatMap((reference) => {
		const was = promised.get(reference.identifier);
		const now = available.get(reference.identifier);
		if (!was || !now) return [];
		const missing = (keys: ArgumentKeys, from: ArgumentKeys, rule: ArgumentRule) =>
			[...keys]
				.filter(([key, presence]) => presence === 'required' && !from.has(key))
				.map(([key]) => ({ reference, key, rule }));
		return [...missing(now, was, 'added-required'), ...missing(was, now, 'removed-required')];
	});
}
