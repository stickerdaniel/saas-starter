import path from 'path';
import type { Owner, StarterWorkspace } from '../../.agents/skills/upstream-sync/layout/v3';
import type { WorkspaceRoot } from '../../packages/tooling/src/path-sets';
import { localeCatalogOf, type LocaleCatalog } from '../english-policy/content';
import type { MAINTAINER_CLI_SCRIPTS } from '../template-setup';
import { WORKSPACE_CHECK_LAYOUT } from '../workspace-check-layout';
import { REPO_ROOT } from './paths';

/**
 * The paths below `under` whose remainder `name` matches, or every path below it without a
 * `name`, or the single path `file`. Both are relative to the owner's directory.
 */
export type PathRule =
	{ readonly under: WorkspaceRoot; readonly name?: RegExp } | { readonly file: string };

/** A PathRule, or every path of the owner that contains `containing` at any depth. */
export type ExceptRule = PathRule | { readonly containing: string };

/** The paths of one owner that a check reads: those `paths` names and `except` does not. */
export interface Route {
	readonly paths: readonly PathRule[];
	readonly except?: readonly ExceptRule[];
}

/** The checks whose files the CheckLayout names per owner. */
export type RoutedCheck =
	| 'misspell'
	| 'eslint'
	| 'svelte-check'
	| 'cli-types'
	| 'skill-types'
	| 'script-types'
	| 'infra-types'
	| 'convex';

export type TypeCheck =
	'svelte-check' | 'cli-types' | 'skill-types' | 'script-types' | 'infra-types' | 'convex';

export interface OwnerChecks {
	/** The directory the owner's paths are relative to: its workspace root, or `''` for the repository root. */
	readonly directory: WorkspaceRoot;
	readonly routes: { readonly [C in RoutedCheck]?: Route };
	/**
	 * The directories of the owner's source code, relative to `directory`. The banned-pattern
	 * scan reads the `.svelte` and `.ts` files below them for code patterns, and the files that
	 * `sourceShippedText` of the layout names below them as shipped text.
	 */
	readonly sources?: readonly WorkspaceRoot[];
	/**
	 * Shipped text that ESLint does not parse: the locale values every surface renders, the
	 * legal pages and llms.txt that routes import raw, the support agent's seed prompt, the
	 * HTML shell, and the text files served as-is from static/.
	 * The banned-pattern scan reads these for a middle dot or em dash only; its code patterns
	 * have no meaning in JSON, SVG or prose.
	 */
	readonly shippedText?: readonly PathRule[];
	/** The directory whose `<language code>.json` files are the product's locale catalogs. */
	readonly localeCatalogs?: WorkspaceRoot;
}

interface CreatorChecks extends OwnerChecks {
	readonly rootScripts: typeof MAINTAINER_CLI_SCRIPTS | readonly [];
	readonly ownScripts: readonly string[];
}

/** Bun arguments, run in the directory of the owner `runsIn`. */
export interface LayoutCommand<O extends Owner> {
	readonly runsIn: StarterWorkspace | O;
	readonly args: readonly string[];
}

/**
 * A whole-project linter, named in the ledger by its key. A run over named files starts it
 * when a named file belongs to an owner in `startedBy`; a full run starts every project.
 */
export interface LintProject<O extends Owner> extends LayoutCommand<O> {
	readonly title: string;
	readonly startedBy: ReadonlyArray<StarterWorkspace | O>;
	/** Narrows `startedBy` to named files below this directory. */
	readonly startedUnder?: string;
	/** Skipped when setup has removed the creator package. */
	readonly needsCreatorPackage?: true;
}

export interface TypeProject<O extends Owner> extends LayoutCommand<O> {
	readonly config: string;
}

export type LayoutTask = 'svelte-kit sync' | 'build-emails' | 'Autumn config' | 'convex compat';

/**
 * Where each check of this checker finds its files and runs, for one layout of the tree. A
 * product adds its own roots as owners `O` and keeps every starter owner.
 */
export interface CheckLayout<O extends Owner = StarterWorkspace> {
	/** The owner of a repository path. */
	readonly ownerOf: (path: string) => StarterWorkspace | O;
	readonly owners: { readonly [K in StarterWorkspace | O]: OwnerChecks } & {
		readonly 'create-saas-starter': CreatorChecks;
	};
	/**
	 * Shipped text below every source directory of every owner, by its path below that
	 * directory: the SVGs components import.
	 */
	readonly sourceShippedText: RegExp;
	/** The project each type check reads, relative to the directory of `runsIn`, and its command. */
	readonly typeProjects: {
		readonly [T in TypeCheck]: { readonly [K in StarterWorkspace | O]?: TypeProject<O> };
	};
	readonly lintProjects: { readonly [name: string]: LintProject<O> };
	/** `convex compat` runs its arguments with the running Bun executable. */
	readonly tasks: { readonly [T in LayoutTask]: LayoutCommand<O> };
}

/** The layout of this checkout: the value the checker runs on. */
export const CHECKOUT_LAYOUT: CheckLayout = WORKSPACE_CHECK_LAYOUT;

/** The locale catalog `file` is in the layout of this checkout, for `check-english.ts`. */
export function checkoutLocaleCatalog(file: string): LocaleCatalog | undefined {
	return localeCatalogFor(CHECKOUT_LAYOUT, file);
}

export function matchesRule(rules: readonly ExceptRule[], relative: string): boolean {
	return rules.some((rule) =>
		'file' in rule
			? relative === rule.file
			: 'containing' in rule
				? relative.includes(rule.containing)
				: relative.startsWith(rule.under) &&
					(rule.name === undefined || rule.name.test(relative.slice(rule.under.length)))
	);
}

/** The owner's checks and the path relative to its directory, the form every route reads. */
export function locateOwner<O extends Owner>(
	layout: CheckLayout<O>,
	file: string
): [owner: StarterWorkspace | O, checks: OwnerChecks, relative: string] {
	const owner = layout.ownerOf(file);
	const checks = layout.owners[owner];
	if (!file.startsWith(checks.directory)) {
		throw new Error(
			`${file} belongs to ${owner}, whose directory ${checks.directory} does not hold it`
		);
	}
	return [owner, checks, file.slice(checks.directory.length)];
}

/** A command of a layout with the absolute directory it runs in. */
export interface ResolvedCommand {
	readonly cwd: string;
	readonly args: readonly string[];
}

export function resolveCommand<O extends Owner>(
	layout: CheckLayout<O>,
	command: LayoutCommand<O>
): ResolvedCommand {
	return { cwd: path.join(REPO_ROOT, layout.owners[command.runsIn].directory), args: command.args };
}

/** The locale catalog `file` is in `layout`, or `undefined` when it is none. */
export function localeCatalogFor<O extends Owner>(
	layout: CheckLayout<O>,
	file: string
): LocaleCatalog | undefined {
	const [, checks, relative] = locateOwner(layout, file);
	if (checks.localeCatalogs === undefined || !relative.startsWith(checks.localeCatalogs)) {
		return undefined;
	}
	const code = /^([^/]+)\.json$/.exec(relative.slice(checks.localeCatalogs.length))?.[1];
	return code === undefined ? undefined : localeCatalogOf(code);
}
