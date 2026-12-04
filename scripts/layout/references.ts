import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { parse as parseSvelte } from 'svelte/compiler';
import ts from 'typescript';

interface PathReference {
	readonly line: number;
	readonly literal: string;
	readonly path: string;
	readonly base: 'file' | 'loose' | 'root' | 'unread';
}

const SCANNED = /\.(?:[cm]?[jt]s|[jt]sx|svelte)$/;
const RELATIVE = /^\.\.?(?:\/|$)/;
const ROOTED = /^[\w@$.-][^\s:*?{}[\]\\]*\/[^\s:*?{}[\]\\]*$/;
const PATH_CALLS = new Set([
	'join',
	'resolve',
	'path.join',
	'path.resolve',
	'posix.join',
	'posix.resolve',
	'path.posix.join',
	'path.posix.resolve'
]);
const DIRNAME_CALLS = new Set(['dirname', 'path.dirname', 'posix.dirname', 'path.posix.dirname']);
const FILE_URL_CALLS = new Set(['fileURLToPath', 'url.fileURLToPath']);
const MODULE_CALLS = new Set([
	'require',
	'require.resolve',
	'import.meta.resolve',
	'vi.mock',
	'vi.doMock',
	'vi.unmock',
	'vi.importActual',
	'vi.importMock'
]);

type Value =
	| { readonly kind: 'path'; readonly path: string; readonly open?: true }
	| { readonly kind: 'url'; readonly path: string; readonly directory: boolean }
	| { readonly kind: 'unread'; readonly path: string };

const URL_ROOT = `file:///${'u/'.repeat(64)}`;
const OTHER_URL_ROOT = `file:///${'v/'.repeat(64)}`;
const URL_ROOT_PATH = new URL(URL_ROOT).pathname;

function fileUrl(
	base: { readonly path: string; readonly directory: boolean },
	relative: string
): Value | undefined {
	const unread = { kind: 'unread', path: relative } as const;
	const from = base.directory ? `${base.path}/` : base.path;
	let url: URL;
	let other: URL;
	try {
		url = new URL(relative, new URL(from, URL_ROOT));
		other = new URL(relative, new URL(from, OTHER_URL_ROOT));
	} catch {
		return unread;
	}
	if (url.protocol !== 'file:' || url.href === other.href) return undefined;
	if (url.host !== '' || /%2f|%5c/i.test(url.pathname)) return unread;
	let pathname: string;
	try {
		pathname = decodeURIComponent(url.pathname);
	} catch {
		return unread;
	}
	return {
		kind: 'url',
		path: posix.relative(URL_ROOT_PATH, pathname) || '.',
		directory: pathname.endsWith('/')
	};
}

const literalText = (node: ts.Node) =>
	ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;

function scriptBlocks(path: string, text: string): Array<{ code: string; offset: number }> {
	if (!path.endsWith('.svelte')) return [{ code: text, offset: 0 }];
	const ast = parseSvelte(text, { modern: true, filename: path });
	return [ast.module, ast.instance].flatMap((script) => {
		if (!script) return [];
		const start = text.indexOf('>', script.attributes.at(-1)?.end ?? script.start) + 1;
		return [{ code: text.slice(start, text.lastIndexOf('</', script.end)), offset: start }];
	});
}

const scannedSource = (path: string): boolean => SCANNED.test(path);

export function pathReferences(file: string, text: string): PathReference[] {
	const found: PathReference[] = [];
	const self = `./${posix.basename(file)}`;
	for (const { code, offset } of scriptBlocks(file, text)) {
		const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
		const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
		const lineOf = (node: ts.Node) =>
			text.slice(0, offset + node.getStart(source)).split('\n').length;
		const constants = new Map<string, ts.Expression | null>();
		const collect = (node: ts.Node): void => {
			if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
				const name = node.name.text;
				const constant =
					ts.isVariableDeclarationList(node.parent) &&
					(node.parent.flags & ts.NodeFlags.Const) !== 0;
				constants.set(name, constants.has(name) || !constant ? null : node.initializer);
			}
			ts.forEachChild(node, collect);
		};
		collect(source);
		const handled = new Set<ts.Node>();
		const evaluating = new Set<string>();
		const closed = (node: ts.Expression): Value | undefined => {
			const value = evaluate(node);
			return value?.kind === 'path' && value.open ? undefined : value;
		};
		const evaluate = (node: ts.Expression): Value | undefined => {
			const expression = ts.isParenthesizedExpression(node)
				? node.expression
				: ts.isNonNullExpression(node) || ts.isAsExpression(node)
					? node.expression
					: node;
			if (expression !== node) return evaluate(expression);
			const spelled = node.getText(source);
			if (spelled === 'import.meta.dirname' || spelled === '__dirname') {
				return { kind: 'path', path: '.' };
			}
			if (spelled === 'import.meta.filename' || spelled === '__filename') {
				return { kind: 'path', path: self };
			}
			if (spelled === 'import.meta.url') return { kind: 'url', path: self, directory: false };
			if (ts.isIdentifier(node)) {
				const initializer = constants.get(node.text);
				if (!initializer || evaluating.has(node.text)) return undefined;
				evaluating.add(node.text);
				const value = closed(initializer);
				evaluating.delete(node.text);
				return value;
			}
			if (ts.isPropertyAccessExpression(node) && ['pathname', 'href'].includes(node.name.text)) {
				const url = closed(node.expression);
				return url?.kind === 'url' ? url : undefined;
			}
			if (ts.isNewExpression(node) && node.expression.getText(source) === 'URL') {
				const [first, second] = node.arguments ?? [];
				const relative = first && literalText(first);
				const base = second && closed(second);
				if (relative === undefined || base?.kind !== 'url') return undefined;
				const url = fileUrl(base, relative);
				if (url) handled.add(first!);
				return url;
			}
			if (!ts.isCallExpression(node)) return undefined;
			const callee = node.expression.getText(source);
			const [first, ...rest] = node.arguments;
			if (FILE_URL_CALLS.has(callee) && first) {
				const url = closed(first);
				return url?.kind === 'url' ? { kind: 'path', path: url.path } : undefined;
			}
			if (DIRNAME_CALLS.has(callee) && first) {
				const path = closed(first);
				return path?.kind === 'path' ? { kind: 'path', path: posix.dirname(path.path) } : undefined;
			}
			if (!PATH_CALLS.has(callee) || !first) return undefined;
			const base = closed(first);
			if (base?.kind !== 'path') return undefined;
			const open = rest.findIndex((argument) => literalText(argument) === undefined);
			const known = open === -1 ? rest : rest.slice(0, open);
			for (const argument of known) handled.add(argument);
			const path = posix.join(base.path, ...known.map((argument) => literalText(argument)!));
			return open === -1 ? { kind: 'path', path } : { kind: 'path', path, open: true };
		};
		const isModuleLiteral = (node: ts.Node) => {
			const parent = node.parent;
			if (
				(ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
				parent.moduleSpecifier === node
			) {
				return true;
			}
			if (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) return true;
			if (ts.isExternalModuleReference(parent)) return true;
			if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) return false;
			const callee = parent.expression;
			return (
				callee.kind === ts.SyntaxKind.ImportKeyword ||
				MODULE_CALLS.has(callee.getText(source)) ||
				callee.getText(source) === 'import.meta.glob'
			);
		};
		const visit = (node: ts.Node): void => {
			if (
				(ts.isCallExpression(node) || ts.isNewExpression(node)) &&
				node.arguments?.some((argument) => literalText(argument) !== undefined)
			) {
				const value = evaluate(node);
				const literals = (node.arguments ?? []).filter((argument) => handled.has(argument));
				if (value && literals.length) {
					found.push({
						line: lineOf(node),
						literal: literals.map((argument) => argument.getText(source)).join(', '),
						path: value.path,
						base: value.kind === 'unread' ? 'unread' : 'file'
					});
				}
			}
			const text = literalText(node);
			const base =
				text === undefined
					? undefined
					: RELATIVE.test(text)
						? 'loose'
						: ROOTED.test(text)
							? 'root'
							: undefined;
			if (base && !handled.has(node) && !isModuleLiteral(node)) {
				found.push({ line: lineOf(node), literal: node.getText(source), path: text!, base });
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return found;
}

interface Change {
	readonly target: string;
	readonly after: string;
}

type Verdict =
	| { readonly kind: 'kept' | 'unplaced' | 'unnamed' }
	| (Change & { readonly kind: 'moved'; readonly image: string })
	| (Change & { readonly kind: 'deleted' | 'split' | 'untracked' | 'unread' });

const atRoot = (path: string) => (path === '.' ? '' : path);
const NAMED_SEGMENT = /(?:^|\/)(?!\.\.?(?:\/|$))[^/]/;

function imageOf(
	place: (path: string) => string | null | undefined,
	tracked: readonly string[],
	target: string
): string | null | 'split' | undefined {
	if (target === '' || target === '..' || target.startsWith('../')) return target;
	if (tracked.includes(target)) return place(target) ?? null;
	const below = tracked.filter((path) => path.startsWith(`${target}/`));
	if (!below.length) return undefined;
	const bases = new Set<string>();
	for (const path of below) {
		const to = place(path);
		if (!to) continue;
		const rest = path.slice(target.length);
		if (!to.endsWith(rest)) return 'split';
		bases.add(to.slice(0, to.length - rest.length));
	}
	if (bases.size > 1) return 'split';
	return bases.size ? [...bases][0]! : null;
}

function judgeReference(
	{ place, home, flatPaths: tracked }: Pick<ReferenceAudit, 'place' | 'home' | 'flatPaths'>,
	file: string,
	{ path, base }: Pick<PathReference, 'path' | 'base'>
): Verdict {
	const moved = place(file);
	if (!moved) return { kind: 'unplaced' };
	if (base === 'unread') return { kind: 'unread', target: path, after: path };
	const from = base === 'root' ? '' : posix.dirname(file);
	const target = atRoot(posix.join(from, path).replace(/\/$/, ''));
	const after = atRoot(
		(base === 'root'
			? posix.join(home(moved), target)
			: posix.join(posix.dirname(moved), path)
		).replace(/\/$/, '')
	);
	const image = imageOf(place, tracked, target);
	if (
		base !== 'file' &&
		(!NAMED_SEGMENT.test(path) || image === undefined || target === '' || target.startsWith('../'))
	) {
		return { kind: 'unnamed' };
	}
	if (image === undefined)
		return after === target ? { kind: 'kept' } : { kind: 'untracked', target, after };
	if (image === 'split') return { kind: 'split', target, after };
	if (image === null) return { kind: 'deleted', target, after };
	const same = after === image || (base === 'root' && target === image);
	return same ? { kind: 'kept' } : { kind: 'moved', target, after, image };
}

export interface KeptReferences {
	readonly from: string;
	readonly sha256: string;
	readonly literals: readonly string[];
	readonly reason: string;
}

const PACKAGE_ROOT =
	'The file moves into the workspace whose root the literal then names, and it works on that workspace.';
const WORKSPACE_OUTPUTS =
	'The file moves into the workspace whose root the literal then names, and the literal names that root or an install or build output of it.';

const FLAT_DATA = 'The file names paths of the flat layout, or of a fork in that layout, as data.';
const CREATED_PROJECT =
	'The file names paths inside a project that the creator writes in the flat layout of archive contract 2.';
const RULE_FIXTURE = 'The rule test passes the path as a fixture file name or setting.';

export const KEPT_REFERENCES: readonly KeptReferences[] = [
	{
		from: '.agents/skills/upstream-report/scripts/upstream-relevance.test.ts',
		sha256: '066fcbc54dea589d950277946b6ce3b0b81fc8b4671f3f9b47d53cc20c6f265a',
		literals: ["'src/lib/emails/components/layout/EmailFooter.svelte'", "'static/favicon.ico'"],
		reason: FLAT_DATA
	},
	{
		from: '.agents/skills/upstream-sync/layout/v3.ts',
		sha256: 'f2e5527b60b868f88426e110067efc6ee32ce59667133c906a062aaf4b2e8de9',
		literals: [
			"'src/lib/effect/errors.ts'",
			"'src/lib/effect/retry.ts'",
			"'src/lib/effect/timeout.ts'",
			"'src/lib/effect/lifetime.ts'",
			"'src/lib/effect/scheduler.ts'",
			"'src/lib/effect/clock.ts'",
			"'src/lib/effect/testing.ts'",
			"'scripts/__fixtures__/static-checks/'",
			"'scripts/'",
			"'src/'",
			"'static/'",
			"'e2e/'",
			"'third-party-notices/'",
			"'scripts/deploy/'",
			"'scripts/desk-computer/'",
			"'scripts/model-eval/'",
			"'scripts/process/'",
			"'scripts/third-party-licenses/'",
			"'src/lib/confect/'",
			"'src/lib/confect/convex-env.d.ts'",
			"'src/lib/convex/'",
			"'src/lib/convex-components/'",
			"'scripts/__fixtures__/convex-surface/'",
			"'scripts/__fixtures__/convex-surface-any/'",
			"'scripts/__fixtures__/convex-surface-broken/'",
			"'src/lib/'",
			"'src/lib/components/ui/'",
			"'src/lib/emails/'",
			"'src/i18n/'",
			"'scripts/sync-locale-catalogs.ts'",
			"'src/test/jsdom-animation-frame.ts'",
			"'src/test/jsdom-animation-frame.test.ts'",
			"'scripts/__fixtures__/static-checks/private-checkout.ts'",
			"'packages/create-saas-starter/bun.lock'",
			"'scripts/layout/'",
			"'scripts/layout/tree/check-workspace-graph.ts'",
			"'scripts/layout/tree/check-workspace-graph.test.ts'",
			"'scripts/layout/tree/command-surface.ts'",
			"'scripts/layout/tree/command-surface.test.ts'",
			"'scripts/layout/tree/workspace-exports.ts'",
			"'scripts/layout/tree/workspace-exports.test.ts'",
			"'scripts/layout/tree/knip-surface.ts'",
			"'scripts/layout/tree/knip-surface.test.ts'",
			"'scripts/layout/tree/inventory-parsers.ts'",
			"'scripts/layout/tree/inventory-parsers.test.ts'",
			"'scripts/layout/tree/inventory-violations.ts'",
			"'scripts/layout/tree/inventory-violations.test.ts'",
			"'scripts/layout/tree/flat-specifiers.ts'",
			"'scripts/layout/tree/flat-specifiers.test.ts'",
			"'scripts/layout/tree/workspace-versions.ts'",
			"'scripts/layout/tree/workspace-versions.test.ts'",
			"'scripts/layout/tree/workflow-commands.ts'",
			"'scripts/layout/tree/workflow-commands.test.ts'",
			"'scripts/layout/tree/catalog-manifest.ts'",
			"'scripts/layout/tree/catalog-manifest.test.ts'",
			"'scripts/__fixtures__/static-checks/workspace-layout.ts'",
			"'scripts/__fixtures__/static-checks/moved-differences.ts'",
			"'.agents/skills/upstream-sync/scripts/workspace-boundary.test.ts'",
			"'.agents/skills/upstream-sync/scripts/layout-consumers.test.ts'",
			"'scripts/build-emails.ts'",
			"'scripts/tsconfig.json'"
		],
		reason: FLAT_DATA
	},
	{
		from: '.agents/skills/upstream-sync/scripts/apply-layout.test.ts',
		sha256: 'd99723c7caf405c3813f5a86a0268ca3a5f170598c3715fe6957e3ad827aabb4',
		literals: [
			"'src/lib/utils.ts'",
			"'src/lib/utils.test.ts'",
			"'src/lib/effect/retry.ts'",
			"'src/lib/effect/errors.ts'",
			"'src/lib/emails/templates/types.ts'",
			"'src/lib/components/ui/button/index.ts'",
			"'src/lib/content/legal-metadata.ts'",
			"'scripts/path-sets.ts'",
			"'scripts/dev.ts'",
			"'src/lib/convex/_generated/dataModel.d.ts'",
			"'src/lib/config/site.ts'",
			"'src/lib/config/legal.ts'",
			"'src/lib/config/origin.ts'",
			"'src/lib/config/origin.test.ts'",
			"'src/'"
		],
		reason: FLAT_DATA
	},
	{
		from: '.agents/skills/upstream-sync/scripts/layout-mapper.ts',
		sha256: 'c22d310bec5fbe550570393b147c1aacaf3bbf0f021cf987b3b31c05c63b833b',
		literals: ["'src/lib/'", "'static/'"],
		reason: FLAT_DATA
	},
	{
		from: '.agents/skills/upstream-sync/scripts/list-upstream-changes.test.ts',
		sha256: '6daddb123ccad716549245a9e0985293621323bfe3db24c117ab88c01ac0c262',
		literals: [
			"'src/i18n/en.json'",
			"'src/routes/layout.css'",
			"'src/lib/components/ui/tokens.css'",
			"'src/lib/convex/schema.ts'",
			"'src/lib/convex-components/betterAuth/adapter.ts'",
			"'src/lib/config/legal.ts'",
			"'src/lib/confect/admin/auditLog/queries.spec.ts'",
			"'src/lib/confect/admin/auditLog/queries.test.ts'",
			"'src/i18n/de.json'",
			"'src/lib/convex/auth.ts'",
			"'scripts/deploy.ts'"
		],
		reason: FLAT_DATA
	},
	{
		from: 'eslint/workspace-aliases.js',
		sha256: 'f6ee1f6ec91bf2eea379e570ec155714c3b9cc268fe8fcd723751528f6da41db',
		literals: ["'src/lib'"],
		reason: 'The path is relative to the directory of each workspace member.'
	},
	{
		from: 'eslint/workspace-aliases.test.ts',
		sha256: '85b7e9232405a6db48014216c3b88b0363f7f0b4102a521416a622b66bd72fa2',
		literals: ["'src/lib/'", "'static/'", "'src/lib/utils.ts'", "'src/lib/components/ui/'"],
		reason: RULE_FIXTURE
	},
	{
		from: 'packages/create-saas-starter/src/archive.ts',
		sha256: '39b2d562cb68cdf26db89712bce3ba0b75966ad0155c8a369f4381ac18079c00',
		literals: [
			"'src/lib/config/site.ts'",
			"'src/lib/config/legal.ts'",
			"'src/lib/content/legal-content-dates.ts'",
			"'src/lib/content/legal-metadata.ts'",
			"'src/lib/docs/catalog.ts'"
		],
		reason: CREATED_PROJECT
	},
	{
		from: 'packages/create-saas-starter/test/archive.test.ts',
		sha256: '793938258efc0ec6a9e737af154635211cc84ca18680bc38408deaffc520389b',
		literals: [
			"'src/lib/config/site.ts'",
			"'src/lib/config/legal.ts'",
			"'src/lib/content/legal-content-dates.ts'",
			"'src/lib/content/legal-metadata.ts'",
			"'src/lib/docs/catalog.ts'"
		],
		reason: CREATED_PROJECT
	},
	{
		from: 'packages/create-saas-starter/test/lifecycle.test.ts',
		sha256: '821cbe980be3a804a50b7c323bdabe343992d646412644977565ff488d6fd3d1',
		literals: [
			"'src/lib/config/site.ts'",
			"'src/lib/config/legal.ts'",
			"'src/lib/content/legal-content-dates.ts'",
			"'src/lib/content/legal-metadata.ts'",
			"'src/lib/docs/catalog.ts'"
		],
		reason: CREATED_PROJECT
	},
	{
		from: 'packages/eslint-plugin/src/rules/effect-leaf-imports.test.ts',
		sha256: '803d7b09f3cc79d8f93acd30fb18f782e78caa89cabbc3561482fc6b7b0a09f4',
		literals: ["'src/lib/effect/retry.ts'", "'src/lib/effect/vitest.ts'"],
		reason: RULE_FIXTURE
	},
	{
		from: 'packages/eslint-plugin/src/rules/effect-no-manual-retry.test.ts',
		sha256: '3763d7abd5a70bbcd2d1df61c0e44ca4802ef352059f0c17b08c002b2cee02e4',
		literals: ["'scripts/deploy.ts'"],
		reason: RULE_FIXTURE
	},
	{
		from: 'packages/eslint-plugin/src/rules/effect-run-boundary.test.ts',
		sha256: 'a8546ce45830011a6df539e38ef7f5672447c391cbbfd60672ed2b2292e290e1',
		literals: ["'src/lib/effect/lifetime.ts'", "'src/lib/server/effect-runtime.ts'"],
		reason: RULE_FIXTURE
	},
	{
		from: 'packages/eslint-plugin/src/rules/no-dynamic-import-rejection-handler.test.ts',
		sha256: '3fadf9a0fac44999ff6e672824f91bcf1e6a07a9a6c74a1975e77129518fbc6f',
		literals: ["'src/lib/components/customer-support/customer-support.svelte'"],
		reason: RULE_FIXTURE
	},
	{
		from: 'packages/eslint-plugin/src/rules/require-svelte-module-extension.test.ts',
		sha256: '389145865a488ad15246e1bd5854b3a4b649f9e4b0f698695a921e0bc5af9987',
		literals: ["'src/lib'", "'src/lib/'"],
		reason: RULE_FIXTURE
	},
	{
		from: 'scripts/__fixtures__/static-checks/compat-harness.ts',
		sha256: '5f0b2bf62b87873cc704e62f2931892e8d6f80448662ec1d7a8158a912735e42',
		literals: ["'scripts'", "'src/lib/convex/'", "'src/lib/convex/tsconfig.json'"],
		reason:
			'The harness copies the scripts of the checker, which stay in the root scripts/, and writes a flat Convex layout into its scratch checkout.'
	},
	{
		from: 'scripts/__fixtures__/static-checks/workspace-layout.ts',
		sha256: '35e8a3f493297f77bcb28fe8844b2942afc56e4afb21e0cf82760eb40e9699e3',
		literals: [
			"'src/i18n/'",
			"'scripts/'",
			"'scripts/tsconfig.json'",
			"'src/'",
			"'src/lib/content/'",
			"'src/app.html'",
			"'static/'",
			"'scripts/build-emails.ts'",
			"'scripts/check-autumn-config.ts'"
		],
		reason: FLAT_DATA
	},
	{
		from: 'scripts/confect-codegen.fixtures.ts',
		sha256: '8b87a9cd3ec2ee30491dad38f0741bd709d27cac410304b98dc57c53b546387c',
		literals: ["'..', 'node_modules'"],
		reason: WORKSPACE_OUTPUTS
	},
	{
		from: 'scripts/confect-parity.ts',
		sha256: 'dffb6ddcf137bfd9730a79b965ec51bef5e030453c7e1ad13917298f39092021',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/convex-consumer-compat.test.ts',
		sha256: '83e3561f5fc482b3eac83284fa862ece3b789d06a6f09aff4de4d4c35e60de09',
		literals: [
			"'src/lib/convex'",
			"'src/lib/confect'",
			"'src/lib/convex/tsconfig.json'",
			"'src/lib/convex/users.ts'",
			"'src/lib/convex/autumn.ts'",
			"'src/lib/convex/'"
		],
		reason: FLAT_DATA
	},
	{
		from: 'scripts/convex-surface.test.ts',
		sha256: 'b55ef9e443960fbe15857339ab77014727bb26c16dc4534cb44e8ddc0a721362',
		literals: ["'__fixtures__'"],
		reason:
			'The test needs a directory without _generated/api.d.ts, and the moved literal names one.'
	},
	{
		from: 'scripts/create-saas-starter-layout.test.ts',
		sha256: '8e256ad32a5b9df939d2c6ff2f3a428a2cf87b8dc85b97f7ccf38606b4cf799f',
		literals: [
			"'src/app.html'",
			"'static/manifest.webmanifest'",
			"'src/lib/convex/_generated/api.d.ts'"
		],
		reason: FLAT_DATA
	},
	{
		from: 'scripts/deploy/branch-head.test.ts',
		sha256: '8dd19fea048ac7231d33d57e8dc0807ce780a2d47cf62568393c6dc938264b89',
		literals: ["'../..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/dev-cloud.ts',
		sha256: '0e1d21ad08ba5330bb2149904748405d3c8b5b3e95c110d78ac6fc8f62370a1d',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/docs-fixture.ts',
		sha256: 'bb09d1ddfcef43720055f4d5d93e3280453636c0fee44a2554f591727cc48114',
		literals: [
			"'..'",
			"'.svelte-kit', 'docs-fixture'",
			"'kit', 'output'",
			"'node'",
			"'node_modules', '$app'",
			"'index.js'"
		],
		reason: WORKSPACE_OUTPUTS
	},
	{
		from: 'scripts/docs-fixture.vite.config.ts',
		sha256: '583e13c542d2fd1a7458ecda7e7e996fc35a6bd90b09d87665f8f9de07ed1bfa',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/e2e-ci.fixtures.ts',
		sha256: '2f48beda71d759bd799f14b9b65cc1ffe6526b5a86aaaae8dde111bc79d59328',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/english-policy/content.test.ts',
		sha256: 'e276487cd38478870bba94810c10f183db1fefc4b289b5fb78e3b57ef2a4d5af',
		literals: ["'src/i18n/en.json'"],
		reason: 'The test passes the path as a label of the text it checks.'
	},
	{
		from: 'scripts/fixture-browser.ts',
		sha256: '98097bf0265e03abb1b268e8d9f80075f00d1ba45579decad1b058cae33bbb3e',
		literals: ["'../'", "'src/lib'"],
		reason: 'The file moves into the app, whose root and #lib directory the literals then name.'
	},
	{
		from: 'scripts/generate-logos.ts',
		sha256: '35afa212576edc11d57d80fc46d94319a0b41e9ebe431b2c3ed5e76323ee3c14',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/layout/tree/check-workspace-graph.ts',
		sha256: '7362c12e4120c44fe0ff54a4f92612c707f7f169e9116eda500fbaca6f53f3e4',
		literals: ["'src/lib'", "'..'"],
		reason:
			'The file is written for its place in the tree, where its literals name the checkout root and the src/lib directory of a workspace.'
	},
	{
		from: 'scripts/og-image-url.test.ts',
		sha256: '45a0d17d15dd45aec53f9a3268b3018c4899aa5b32dc3c5d475d6f30e9ba8472',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'scripts/path-sets.test.ts',
		sha256: 'cba315c54a188276dc03385d2725f22bc8ba5190bf13f6c7d5a1daa0de28bd77',
		literals: [
			"'e2e/public-a11y.spec.ts'",
			"'src/lib/confect/admin/auditLog/queries.test.ts'",
			"'scripts/__fixtures__/static-checks/private-checkout.ts'",
			"'src/lib/confect/admin/journey/journeyStore.fixtures.ts'",
			"'src/lib/components/tables/test-fixtures/TableScrollHarness.svelte'",
			"'src/lib/effect/vitest.ts'"
		],
		reason: FLAT_DATA
	},
	{
		from: 'scripts/template-setup.ts',
		sha256: 'c1633625ac3dd8fe9370bf74225ed972f4c6fb03c78245ec8be0ff457829ba2b',
		literals: [
			"'src/lib/config/site.ts'",
			"'src/lib/config/legal.ts'",
			"'src/lib/content/legal-content-dates.ts'",
			"'static/manifest.webmanifest'",
			"'src/app.html'",
			"'src/lib/docs/catalog.ts'",
			"'static/logo.svg'",
			"'src/lib/content/llms.txt'",
			"'src/lib/confect/support/instructions.txt'"
		],
		reason: FLAT_DATA
	},
	{
		from: 'scripts/third-party-licenses/inputs.test.ts',
		sha256: 'ef5018b4b1dd14df70ea20cfa3602fa50d551088680a9b36f50a90a770c741f1',
		literals: ["'src/lib/components/ui/primitives.css'"],
		reason: 'The test writes the file into its own scratch directory.'
	},
	{
		from: 'scripts/third-party-licenses/kit-build.test.ts',
		sha256: 'c0207ce31d2392726a01a916f0d65cad31dbb5a199b94d1c556ae75db1733a43',
		literals: ["'../..'", "'node_modules/vite/bin/vite.js'", "'node_modules'"],
		reason: WORKSPACE_OUTPUTS
	},
	{
		from: 'scripts/ui-properties.ts',
		sha256: 'bd7cd7bc6de0a45e7ebab5514c4080b88b717dbc42ed5222b6473f216aea9350',
		literals: ["'..'", "'test-results', 'properties'"],
		reason: WORKSPACE_OUTPUTS
	},
	{
		from: 'scripts/vitest-sequencer.test.ts',
		sha256: 'd1688c01b10f32f1229a90a0e26c20b343fc768fcc62331d24c254991fcfc833',
		literals: ["'..'"],
		reason: PACKAGE_ROOT
	},
	{
		from: 'src/lib/server/effect-runtime.logging.test.ts',
		sha256: 'cec2d6451d9b7ee580713d19e85d7ffb4427d91577681fc0221cfd5699a54dcf',
		literals: ["'../convex/http.ts'"],
		reason:
			'The key is relative to the glob of src/lib/confect/convexTest.modules.ts, and confect/ and convex/ move together.'
	}
];

const named = (path: string) => (path === '' ? 'the checkout root' : path);

function describeVerdict(verdict: Extract<Verdict, Change>) {
	const at = `which resolves to ${named(verdict.target)}`;
	if (verdict.kind === 'moved') {
		return `${at}; the move places it at ${named(verdict.image)}, and the literal then names ${named(verdict.after)}`;
	}
	if (verdict.kind === 'split') return `${at}; the move splits it`;
	if (verdict.kind === 'deleted') return `${at}; the move deletes it`;
	if (verdict.kind === 'unread') return 'whose file URL has no path the audit can read';
	return `${at}, which nothing tracked holds; the move makes the literal name ${named(verdict.after)}`;
}

interface ReferenceAudit {
	readonly place: (path: string) => string | null | undefined;
	readonly home: (path: string) => string;
	readonly flatPaths: readonly string[];
	readonly read: (path: string) => string;
	readonly bound: ReadonlySet<string>;
	readonly kept: readonly KeptReferences[];
}

export function referenceProblems(audit: ReferenceAudit): string[] {
	const { flatPaths, read, bound, kept } = audit;
	const problems: string[] = [];
	const entries = new Map(kept.map((entry) => [entry.from, entry]));
	for (const entry of kept) {
		if (bound.has(entry.from)) {
			problems.push(`${entry.from} has a replacement and kept references; keep it in one of them`);
		} else if (!flatPaths.includes(entry.from) || !scannedSource(entry.from)) {
			problems.push(`${entry.from} has kept references and is no tracked source`);
		}
	}
	for (const file of flatPaths) {
		if (!scannedSource(file) || bound.has(file)) continue;
		const text = read(file);
		let references: PathReference[];
		try {
			references = pathReferences(file, text);
		} catch (error) {
			problems.push(`${file} has static path references the audit cannot read: ${String(error)}`);
			continue;
		}
		const changed = references.flatMap((reference) => {
			const verdict = judgeReference(audit, file, reference);
			return 'target' in verdict ? [{ reference, verdict }] : [];
		});
		const entry = entries.get(file);
		if (entry && createHash('sha256').update(text).digest('hex') !== entry.sha256) {
			problems.push(
				`${file} changed since its kept references in scripts/layout/references.ts were written; review them against the new file and record its SHA-256`
			);
			continue;
		}
		const keep = new Set(entry?.literals);
		for (const { reference, verdict } of changed) {
			if (keep.has(reference.literal)) continue;
			problems.push(
				`${file}:${reference.line} names ${reference.literal}, ${describeVerdict(verdict)}. Bind the file in scripts/layout/replacements.ts or keep the literal in scripts/layout/references.ts`
			);
		}
		const flagged = new Set(changed.map(({ reference }) => reference.literal));
		for (const literal of entry?.literals ?? []) {
			if (!flagged.has(literal)) {
				problems.push(`${file} keeps ${literal}, which names the same path after the move`);
			}
		}
	}
	return problems;
}
