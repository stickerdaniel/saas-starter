/**
 * Enumerate the function surface a Convex tree publishes.
 *
 * Read Convex's generated `api` and `internal` types directly because every
 * source-level reimplementation drifts. An earlier version walked the tree and
 * classified exports itself. Successive reviews found component boundaries,
 * skipped files, module syntax, and marker-shaped values where it disagreed
 * with Convex. The generated types already answer those questions.
 *
 * `freshSurfaceOf` mirrors Convex's reviewed entry-point traversal and runs its
 * `apiCodegen` over the current tree, so an uncommitted or stale
 * `_generated/api.d.ts` cannot hide a module that deployment would publish.
 * Source fingerprints stop the check when the mirrored Convex rules change.
 * `ApiFromModules` and `FilterApi` compute
 * the callable function set from those modules. Kind and visibility come from
 * each `FunctionReference<kind, visibility, ...>` leaf, while `components` stays
 * outside `api` exactly as it does for a caller.
 *
 * A historical tree must execute this reader from a checkout with its own
 * frozen install. Conditional types supplied by Convex or another package can
 * change a registration's kind or remove it without producing `any` or a
 * diagnostic.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const SURFACE_READER = fileURLToPath(import.meta.url);

export type Visibility = 'public' | 'internal';
export type Kind = 'mutation' | 'query' | 'action';
export type Registration = { kind: Kind; visibility: Visibility };
/** identifier -> how it is published, e.g. `users:viewer`. */
export type Surface = Map<string, Registration>;

type SourceFingerprintProfile = {
	version: string;
	hashes: Readonly<Record<string, string>>;
	modulePathSort: 'native' | 'compareModulePaths';
};

export function matchSourceFingerprintProfile(
	version: string,
	hashes: Readonly<Record<string, string>>,
	profiles: readonly SourceFingerprintProfile[]
): SourceFingerprintProfile | null {
	const entries = Object.entries(hashes);
	return (
		profiles.find(
			(profile) =>
				profile.version === version &&
				Object.keys(profile.hashes).length === entries.length &&
				entries.every(([name, hash]) => profile.hashes[name] === hash)
		) ?? null
	);
}

const REVIEWED_SOURCE_PROFILES = [
	{
		version: '1.42.1',
		modulePathSort: 'native',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'dd5d416160b4894dbbb57aa52e7e0eca7501020e1d86aaabaeb512446b2ded3e'
		}
	},
	{
		version: '1.43.0',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	},
	{
		version: '1.46.0',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	},
	{
		version: '1.48.0',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	},
	{
		version: '1.49.0',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	},
	{
		version: '1.51.0',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	},
	{
		version: '1.51.2',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	},
	{
		version: '1.52.0',
		modulePathSort: 'compareModulePaths',
		hashes: {
			walkDir: '4c919037c32317c308d7e80385b8a81e504057c4fc2a49ffebed64fa934b6bd7',
			entryPoints: '5bf6676879e3cf0078f6a859a0477dff34ea9769da4d7800887b3e0872d4ee5e',
			consistentPathSort: '9aa2d4e6c97438906e15cf9cf0587437db1e23842cf71d0f0dfa49cf80fc6e48',
			doApiCodegen: 'f31f035af1ac43bfb380ef0661943436921ee43ac03522ba5780e853c59ca8b5'
		}
	}
] as const satisfies readonly SourceFingerprintProfile[];

// The extension family Convex bundles as entry points. Only the consumer scan
// needs it now: which of these files the backend publishes is api.d.ts's answer.
export const ENTRY_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

function compilerOptions(convexRoot: string): ts.CompilerOptions {
	const configPath = path.join(convexRoot, 'tsconfig.json');
	if (!existsSync(configPath)) {
		throw new Error(`convex-surface: no tsconfig.json in ${convexRoot}`);
	}
	const read = ts.readConfigFile(configPath, ts.sys.readFile);
	if (read.error) {
		throw new Error(
			`convex-surface: ${ts.flattenDiagnosticMessageText(read.error.messageText, ' ')}`
		);
	}
	const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, convexRoot);
	// A config that only half-parses would silently compile under defaults, and
	// the surface it produced would be a guess.
	if (parsed.errors.length > 0) {
		throw new Error(
			`convex-surface: ${configPath} did not parse:\n  ${parsed.errors
				.map((error) => ts.flattenDiagnosticMessageText(error.messageText, ' '))
				.join('\n  ')}`
		);
	}
	return { ...parsed.options, noEmit: true, skipLibCheck: true };
}

/** `api.users.viewer` -> `users:viewer`. */
function identifierOf(pathSegments: string[]): string | null {
	if (pathSegments.length < 2) return null;
	const fn = pathSegments[pathSegments.length - 1]!;
	return `${pathSegments.slice(0, -1).join('/')}:${fn}`;
}

/**
 * Reads the committed `_generated/api.d.ts` unless `freshApi` supplies the
 * declaration text, which is then compiled from memory beside it.
 */
export function surfaceOf(
	convexRoot: string,
	protectedIdentifiers: ReadonlySet<string> = new Set(),
	freshApi?: string
): Surface {
	const entry = path.resolve(
		convexRoot,
		'_generated',
		freshApi === undefined ? 'api.d.ts' : '.fresh-api.d.ts'
	);
	if (freshApi === undefined && !existsSync(entry)) {
		throw new Error(`convex-surface: ${entry} is missing, so nothing states what is published`);
	}
	const options = compilerOptions(convexRoot);
	const host = ts.createCompilerHost(options);
	if (freshApi !== undefined) {
		// The entry has to sit in `_generated/` so its relative module imports
		// resolve, but writing it there would put a scratch file into a tree that
		// parallel readers walk. The compiler sees it, the disk never does.
		const isEntry = (fileName: string): boolean => path.resolve(fileName) === entry;
		const { fileExists, readFile, getSourceFile } = host;
		host.fileExists = (fileName) => isEntry(fileName) || fileExists(fileName);
		host.readFile = (fileName) => (isEntry(fileName) ? freshApi : readFile(fileName));
		host.getSourceFile = (fileName, languageVersion, ...rest) =>
			isEntry(fileName)
				? ts.createSourceFile(fileName, freshApi, languageVersion, true)
				: getSourceFile(fileName, languageVersion, ...rest);
	}
	const program = ts.createProgram([entry], options, host);
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(entry);
	if (!source) throw new Error(`convex-surface: could not read ${entry}`);
	const moduleSymbol = checker.getSymbolAtLocation(source);
	if (!moduleSymbol) throw new Error(`convex-surface: ${entry} is not a module`);

	const leaf = /^FunctionReference<"(query|mutation|action)", "(public|internal)"/;
	const sourceLeaf = /^Registered(Query|Mutation|Action)<"(public|internal)"/;
	const registrationOf = (type: ts.Type): Registration | null => {
		const published = leaf.exec(checker.typeToString(type));
		if (published) {
			return { kind: published[1] as Kind, visibility: published[2] as Visibility };
		}
		const registered = sourceLeaf.exec(checker.typeToString(type));
		if (!registered) return null;
		return {
			kind: registered[1]!.toLowerCase() as Kind,
			visibility: registered[2] as Visibility
		};
	};

	const assertedBindingRegistration = (
		declaration: ts.Declaration,
		exportName: string
	): Registration | null => {
		if (!ts.isBindingElement(declaration)) return null;
		const pattern = declaration.parent;
		if (!ts.isObjectBindingPattern(pattern) || !ts.isVariableDeclaration(pattern.parent))
			return null;
		let initializer = pattern.parent.initializer;
		if (!initializer) return null;
		while (
			ts.isParenthesizedExpression(initializer) ||
			ts.isAsExpression(initializer) ||
			ts.isTypeAssertionExpression(initializer) ||
			ts.isSatisfiesExpression(initializer)
		) {
			initializer = initializer.expression;
		}
		const objectType = checker.getTypeAtLocation(initializer);
		const property = checker.getPropertyOfType(objectType, exportName);
		if (!property) return null;
		const location = property.valueDeclaration ?? property.declarations?.[0] ?? initializer;
		return registrationOf(checker.getTypeOfSymbolAtLocation(property, location));
	};

	// TypeScript has many ways to recover an invalid registration as `any`
	// (missing export, property, callable signature, or identifier). Inspect the
	// value exports that correspond to functions the deployed consumer actually
	// referenced and fail on the effect itself. An adapter may intentionally erase
	// an object destructure after the dependency has produced real registrations.
	// Recover that narrow case from the pre-assertion type; unrelated `any` exports
	// stay outside this focused compatibility guard.
	const recoveredSurface: Surface = new Map();
	const recoveredModules = new Set<string>();
	const erasedPromises: string[] = [];
	const moduleExports = new Map<string, ts.Symbol[]>();
	const promisedNames = [...protectedIdentifiers].flatMap((identifier) => {
		const named = /^(.+)\/([^/]+):\*$/.exec(identifier);
		return named ? [identifier, `${named[1]}:${named[2]}`] : [identifier];
	});
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings) continue;
		if (!ts.isNamespaceImport(statement.importClause.namedBindings)) continue;
		if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
		const moduleName = statement.moduleSpecifier.text
			.replace(/^\.\.\//, '')
			.replace(/\.[^.]+$/, '');
		const alias = checker.getSymbolAtLocation(statement.importClause.namedBindings.name);
		const exports = alias ? checker.getExportsOfModule(checker.getAliasedSymbol(alias)) : null;
		if (exports) moduleExports.set(moduleName, exports);
		const promisedHere = promisedNames.filter((identifier) =>
			identifier.startsWith(`${moduleName}:`)
		);
		if (promisedHere.length === 0) continue;
		if (!exports) {
			erasedPromises.push(...promisedHere);
			continue;
		}
		const isValueExport = (candidate: ts.Symbol): boolean => {
			const target =
				candidate.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(candidate) : candidate;
			return Boolean(target.flags & ts.SymbolFlags.Value);
		};
		const wildcard = promisedHere.includes(`${moduleName}:*`);
		const exportNames = wildcard
			? exports.filter(isValueExport).map((candidate) => candidate.getName())
			: promisedHere.map((identifier) => identifier.slice(moduleName.length + 1));
		let wildcardRecovered = false;
		let wildcardFailed = false;
		for (const exportName of exportNames) {
			const identifier = `${moduleName}:${exportName}`;
			const exported = exports.find((candidate) => candidate.getName() === exportName);
			const declaration = exported?.valueDeclaration ?? exported?.declarations?.[0];
			if (!exported || !declaration) continue;
			if (!protectedIdentifiers.has(identifier) && !isValueExport(exported)) continue;
			// A named re-export has an ExportSpecifier declaration and no
			// valueDeclaration. Reading only the latter skipped exactly the alias form
			// expand-contract encourages when its upstream value drifted to any.
			const type = checker.getTypeOfSymbolAtLocation(exported, declaration);
			if (!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) continue;
			const recovered = assertedBindingRegistration(declaration, exportName);
			if (recovered) {
				recoveredSurface.set(identifier, recovered);
				wildcardRecovered = true;
				continue;
			}
			erasedPromises.push(identifier);
			wildcardFailed = true;
		}
		if (wildcard && wildcardRecovered && !wildcardFailed) recoveredModules.add(moduleName);
	}
	// An erased export `foo:bar` makes FilterApi drop the `foo.bar` node from
	// `api` and `internal`, together with the namespace of a module `foo/bar`
	// that Convex still deploys. The unfiltered `fullApi` keeps that node, typed
	// by Convex's own per-module mapping.
	const apiDeclaration = checker
		.getExportsOfModule(moduleSymbol)
		.find((exported) => exported.getName() === 'api')?.valueDeclaration;
	const fullApiNode =
		apiDeclaration &&
		ts.isVariableDeclaration(apiDeclaration) &&
		apiDeclaration.type &&
		ts.isTypeReferenceNode(apiDeclaration.type)
			? apiDeclaration.type.typeArguments?.[0]
			: undefined;
	const fullApi = fullApiNode && checker.getTypeFromTypeNode(fullApiNode);
	const propertyType = (type: ts.Type, name: string): ts.Type | undefined => {
		const property = checker.getPropertyOfType(type, name);
		return property && checker.getTypeOfSymbol(property);
	};
	const erasedExport = (moduleName: string, exportName: string): boolean => {
		const exported = moduleExports
			.get(moduleName)
			?.find((candidate) => candidate.getName() === exportName);
		const declaration = exported?.valueDeclaration ?? exported?.declarations?.[0];
		if (!exported || !declaration) return false;
		const type = checker.getTypeOfSymbolAtLocation(exported, declaration);
		return Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
	};
	for (const [moduleName, exports] of moduleExports) {
		// A promise reaches this module through its own path, a path below it
		// such as `foo/bar/baz:*` from `(api as any).foo.bar.baz`, or a namespace
		// above it such as `foo/bar:*` for the module `foo/bar/x`.
		const promisedHere = [...protectedIdentifiers].filter((identifier) => {
			const [promisedPath = '', name] = identifier.split(':');
			return (
				promisedPath === moduleName ||
				promisedPath.startsWith(`${moduleName}/`) ||
				(name === '*' && moduleName.startsWith(`${promisedPath}/`))
			);
		});
		if (promisedHere.length === 0) continue;
		const segments = moduleName.split('/');
		const shadowed = segments.some(
			(segment, index) => index > 0 && erasedExport(segments.slice(0, index).join('/'), segment)
		);
		if (!shadowed) continue;
		if (!fullApi) {
			erasedPromises.push(...promisedHere);
			continue;
		}
		const node = segments.reduce<ts.Type | undefined>(
			(type, segment) => type && propertyType(type, segment),
			fullApi
		);
		if (!node) continue;
		for (const exported of exports) {
			const type = propertyType(node, exported.getName());
			const registration = type && registrationOf(type);
			if (registration) recoveredSurface.set(`${moduleName}:${exported.getName()}`, registration);
		}
	}
	if (erasedPromises.length > 0) {
		throw new Error(
			`convex-surface: protected value exports became any or unknown, refusing to let dependency drift erase them:\n  ${[
				...new Set(erasedPromises)
			].join('\n  ')}`
		);
	}

	const surface: Surface = new Map(recoveredSurface);
	const referenceFields = ['_type', '_visibility', '_args', '_returnType', '_componentPath'];
	const isReferenceConstituent = (type: ts.Type): boolean =>
		referenceFields.every((field) => checker.getPropertyOfType(type, field) !== undefined);

	const protectedBelow = (segments: string[]): string[] => {
		if (segments.length === 0) return [...protectedIdentifiers];
		const prefix = segments.join('/');
		return [...protectedIdentifiers].filter(
			(identifier) => identifier.startsWith(`${prefix}/`) || identifier.startsWith(`${prefix}:`)
		);
	};

	const walk = (type: ts.Type, segments: string[], depth: number): void => {
		// Convex has no module nesting limit. A bound remains as a cycle guard, but
		// exceeding it is a hard failure: silently returning would erase a valid
		// deep promise from the baseline.
		if (depth > 100) {
			throw new Error(`convex-surface: api type nesting exceeded 100 at ${segments.join('.')}`);
		}
		const identifier = identifierOf(segments);
		const erasedType = Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
		const stringIndexed = checker.getIndexInfoOfType(type, ts.IndexKind.String) !== undefined;
		const promisedBelow = protectedBelow(segments);
		if (promisedBelow.length > 0 && (erasedType || stringIndexed)) {
			const recovered =
				recoveredModules.has(segments.join('/')) ||
				promisedBelow.every(
					(promised) => promised !== `${segments.join('/')}:*` && surface.has(promised)
				);
			if (!recovered) {
				throw new Error(
					`convex-surface: protected api branch became any, unknown, or string-indexed at ${segments.join('.') || '<root>'}`
				);
			}
			if (erasedType) return;
		}
		const registration = registrationOf(type);
		if (registration) {
			if (identifier) surface.set(identifier, registration);
			// A node can be both a function and a namespace (`foo.ts` exports bar,
			// `foo/bar.ts` exports baz). Split the intersection and walk only its
			// namespace constituents. Filtering marker *names* is unsafe: `_type`,
			// `_args`, and the other markers are also valid Convex module segments.
			if (type.isIntersection()) {
				for (const constituent of type.types) {
					if (!isReferenceConstituent(constituent)) {
						walk(constituent, segments, depth + 1);
					}
				}
			}
			return;
		}
		for (const property of checker.getPropertiesOfType(type)) {
			walk(checker.getTypeOfSymbol(property), [...segments, property.getName()], depth + 1);
		}
	};

	for (const exported of checker.getExportsOfModule(moduleSymbol)) {
		// `components` is deliberately absent: a component's functions live in
		// their own namespace and are not callable through `api`.
		if (exported.getName() !== 'api' && exported.getName() !== 'internal') continue;
		const declaration = exported.valueDeclaration ?? exported.declarations?.[0];
		if (!declaration) continue;
		walk(checker.getTypeOfSymbolAtLocation(exported, declaration), [], 0);
	}
	if (surface.size === 0) {
		throw new Error(`convex-surface: ${entry} published no functions, which cannot be right`);
	}
	return surface;
}

export async function freshSurfaceOf(
	convexRoot: string,
	protectedIdentifiers: ReadonlySet<string> = new Set()
): Promise<Surface> {
	convexRoot = path.resolve(convexRoot);
	const require = createRequire(path.join(convexRoot, 'tsconfig.json'));
	const convexPackageJson = require.resolve('convex/package.json');
	const convexPackageRoot = path.dirname(convexPackageJson);
	const sourcePath = (relativePath: string): string =>
		path.join(convexPackageRoot, 'src', relativePath);
	const sourceUrl = (relativePath: string): string => pathToFileURL(sourcePath(relativePath)).href;
	const version = (JSON.parse(readFileSync(convexPackageJson, 'utf8')) as { version?: string })
		.version;
	const bundlerPath = sourcePath('bundler/index.ts');
	const bundlerSource = readFileSync(bundlerPath, 'utf8');
	const reviewedSources = [
		{ path: bundlerPath, name: 'walkDir' },
		{ path: bundlerPath, name: 'entryPoints' },
		{ path: sourcePath('bundler/fs.ts'), name: 'consistentPathSort' },
		{ path: sourcePath('cli/lib/codegen.ts'), name: 'doApiCodegen' }
	];
	const sourceHashes: Record<string, string> = {};
	for (const reviewed of reviewedSources) {
		const sourceText = readFileSync(reviewed.path, 'utf8');
		const sourceFile = ts.createSourceFile(
			reviewed.path,
			sourceText,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS
		);
		const declaration = sourceFile.statements.find(
			(statement): statement is ts.FunctionDeclaration =>
				ts.isFunctionDeclaration(statement) && statement.name?.text === reviewed.name
		);
		if (!declaration) {
			throw new Error(`convex-surface: Convex no longer defines ${reviewed.name}`);
		}
		sourceHashes[reviewed.name] = createHash('sha256')
			.update(declaration.getText(sourceFile).replaceAll('\r\n', '\n'))
			.digest('hex');
	}
	const sourceProfile = matchSourceFingerprintProfile(
		version ?? 'unknown',
		sourceHashes,
		REVIEWED_SOURCE_PROFILES
	);
	if (!sourceProfile) {
		throw new Error(
			`convex-surface: Convex ${version ?? 'unknown'} discovery rules changed (${Object.entries(
				sourceHashes
			)
				.map(([name, hash]) => `${name}=${hash}`)
				.join(', ')})`
		);
	}
	const extensionBlock = /const ENTRY_POINT_EXTENSIONS = \[([\s\S]*?)\];/.exec(bundlerSource)?.[1];
	const extensions = extensionBlock
		? [...extensionBlock.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]!)
		: [];
	if (extensions.length === 0) {
		throw new Error('convex-surface: could not read Convex entry-point extensions');
	}
	const modulePaths: string[] = [];
	const visit = (directory: string): void => {
		for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
			a.name < b.name ? -1 : a.name > b.name ? 1 : 0
		)) {
			const absolute = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				if (existsSync(path.join(absolute, 'convex.config.ts'))) continue;
				visit(absolute);
				continue;
			}
			if (!entry.isFile()) continue;
			const relative = path.relative(convexRoot, absolute);
			const base = path.basename(absolute);
			const extension = path.extname(absolute).toLowerCase();
			if (relative.startsWith(`_deps${path.sep}`)) {
				throw new Error(`convex-surface: ${relative} uses Convex's reserved _deps directory`);
			}
			if (!extensions.some((candidate) => relative.endsWith(candidate))) continue;
			if (relative.startsWith(`_generated${path.sep}`)) continue;
			if (base.startsWith('.') || base.startsWith('#')) continue;
			if (base === 'schema.ts' || base === 'schema.js') continue;
			if ((base.match(/\./g) ?? []).length > 1 || relative.includes(' ')) continue;
			if (
				(extension === '.ts' || extension === '.tsx') &&
				!/^\s{0,100}(import|export)/m.test(readFileSync(absolute, 'utf8'))
			)
				continue;
			modulePaths.push(relative);
		}
	};
	visit(convexRoot);
	const { apiCodegen } = (await import(sourceUrl('cli/codegen_templates/api.ts'))) as {
		apiCodegen: (modulePaths: string[]) => { DTS?: string };
	};
	if (sourceProfile.modulePathSort === 'native') {
		modulePaths.sort();
	} else {
		const { compareModulePaths } = (await import(sourceUrl('cli/codegen_templates/common.ts'))) as {
			compareModulePaths: (left: string, right: string) => number;
		};
		modulePaths.sort(compareModulePaths);
	}
	const generated = apiCodegen(modulePaths).DTS;
	if (!generated) throw new Error('convex-surface: Convex did not generate an api declaration');
	return surfaceOf(convexRoot, protectedIdentifiers, generated);
}

if (import.meta.main) {
	const convexRoot = process.argv[2];
	if (!convexRoot) throw new Error('convex-surface: expected the Convex root path');
	const protectedIdentifiers = new Set<string>(
		JSON.parse(process.env.CONVEX_SURFACE_PROTECTED_IDENTIFIERS ?? '[]') as string[]
	);
	process.stdout.write(
		JSON.stringify([...(await freshSurfaceOf(convexRoot, protectedIdentifiers))])
	);
}
