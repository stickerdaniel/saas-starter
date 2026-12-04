import { posix } from 'node:path';
import ts from 'typescript';
import {
	ownerAt,
	isStarterWorkspace,
	WORKSPACES,
	type StarterWorkspace
} from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { saveManifests } from './manifests.ts';
import { readText, StaleInput, treeFiles, writeText, type Run } from './run.ts';

/**
 * A Vite or Vitest config. Vite bundles each one before Node loads it, and keeps every bare
 * specifier external.
 */
const CONFIG_FILE = /^(?:apps|packages)\/[^/]+\/vite(?:st)?\.config\.[cm]?[jt]s$/;
const PACKAGE_ALIAS = '#repo/';
const PACKAGE_SCOPE = '@repo/';
const KEY = `${PACKAGE_ALIAS}*`;
const TARGET = `${PACKAGE_SCOPE}*`;
const SUFFIXES = ['', '.ts', '.js', '/index.ts', '/index.js'];

interface Specifier {
	readonly text: string;
	readonly start: number;
	readonly end: number;
}

function moduleSpecifiers(path: string, text: string): Specifier[] {
	const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
	const found: Specifier[] = [];
	const add = (node: ts.Node | undefined) => {
		if (node && ts.isStringLiteralLike(node))
			found.push({ text: node.text, start: node.getStart(source) + 1, end: node.getEnd() - 1 });
	};
	const visit = (node: ts.Node): void => {
		if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
		else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
			add(node.arguments[0]);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

function localTarget(
	files: ReadonlySet<string>,
	imports: Readonly<Record<string, string>>,
	root: string,
	importer: string,
	specifier: string
): string | undefined {
	let base: string | undefined;
	if (specifier.startsWith('.')) base = posix.join(posix.dirname(importer), specifier);
	else if (specifier.startsWith('#')) {
		const key = Object.keys(imports).find(
			(entry) => entry.endsWith('*') && specifier.startsWith(entry.slice(0, -1))
		);
		const target = key === undefined ? undefined : imports[key];
		if (key && target?.startsWith('./'))
			base = posix.join(root, target.slice(0, -1) + specifier.slice(key.length - 1));
	}
	if (base === undefined) return undefined;
	const candidates = [base, base.replace(/\.js$/, '')].flatMap((stem) =>
		SUFFIXES.map((suffix) => stem + suffix)
	);
	return candidates.find((candidate) => files.has(candidate) && candidate.startsWith(root));
}

/**
 * The files of a workspace that Vite bundles into one of its config files: the config and every
 * file it reaches through relative specifiers and the workspace's own path aliases.
 */
export function configBundles(
	files: readonly string[],
	text: (path: string) => string,
	imports: (workspace: StarterWorkspace) => Readonly<Record<string, string>>
): Map<StarterWorkspace, string[]> {
	const present = new Set(files);
	const bundles = new Map<StarterWorkspace, string[]>();
	for (const config of files.filter((path) => CONFIG_FILE.test(path))) {
		const owner = ownerAt(config);
		if (!isStarterWorkspace(owner)) continue;
		const { root } = WORKSPACES[owner];
		const seen = new Set(bundles.get(owner));
		const pending = [config];
		for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
			if (seen.has(file)) continue;
			seen.add(file);
			for (const { text: specifier } of moduleSpecifiers(file, text(file))) {
				const target = localTarget(present, imports(owner), root, file, specifier);
				if (target) pending.push(target);
			}
		}
		bundles.set(owner, [...seen].sort());
	}
	return bundles;
}

/**
 * Names another workspace through the `#repo/*` imports entry of its own manifest in each file that
 * Vite bundles into a config. Vite leaves a bare specifier external, so Node would load the
 * TypeScript source of the other workspace, which Node 22.17 cannot. An alias it bundles.
 */
export function writeConfigBundles(run: Run): void {
	const bundles = configBundles(
		treeFiles(run),
		(path) => readText(run, path),
		(workspace) => run.manifests.get(workspace)?.imports ?? {}
	);
	for (const [owner, files] of bundles) {
		let rewritten = false;
		for (const file of files) {
			const text = readText(run, file);
			const edits = moduleSpecifiers(file, text).filter(({ text: specifier }) =>
				specifier.startsWith(PACKAGE_SCOPE)
			);
			if (!edits.length) continue;
			rewritten = true;
			writeText(
				run,
				file,
				edits.reduceRight(
					(current, { start }) =>
						current.slice(0, start) + PACKAGE_ALIAS + current.slice(start + PACKAGE_SCOPE.length),
					text
				)
			);
		}
		if (!rewritten) continue;
		const manifest = run.manifests.get(owner);
		if (!manifest) throw new Error(`No manifest for ${owner}`);
		const held = manifest.imports?.[KEY];
		if (held !== undefined && held !== TARGET)
			throw new StaleInput(`${WORKSPACES[owner].root}package.json imports ${KEY} as ${held}`);
		manifest.imports = { ...manifest.imports, [KEY]: TARGET };
	}
	saveManifests(run);
}
