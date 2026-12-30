import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import knowledgePolicy from '../../knowledge-policy.config';
import {
	isJavaScriptSourceFile,
	proseKindForFile,
	type ProseKind
} from '../english-policy/content';
import { matchesKnowledgeCandidate } from '../knowledge-policy/policy';
import { CONFIG } from './config';
import {
	CHECKOUT_LAYOUT,
	localeCatalogFor,
	locateOwner,
	matchesRule,
	type CheckLayout,
	type RoutedCheck,
	type TypeCheck
} from './layout';

const BANNED_PATTERN_SOURCE = /\.(?:svelte|ts)$/;
const ACTIONLINT_SOURCE = /^\.github\/(?:actionlint|(?:workflows|actions)\/.+)\.ya?ml$/;

/**
 * Which checks are responsible for a repo-relative path. The only place a file set is
 * derived from the path itself, so a check cannot disagree with the ledger about its own
 * scope, and a new check has to declare a route to be accounted for. A check the layout
 * routes reads a path when the route of the path's owner names it; the rest are the same
 * for every owner.
 *
 * Prettier is the one route that is not a path predicate, because the mapping from
 * filename to parser belongs to Prettier and moves when Prettier moves. It is resolved
 * by prettierFormattableFiles() in prettier.ts and reaches the ledger through filesFor().
 */
export function routesOf<O extends Owner>(layout: CheckLayout<O>) {
	const routed = (check: RoutedCheck) => (file: string) => {
		const [, checks, relative] = locateOwner(layout, file);
		const route = checks.routes[check];
		return (
			route !== undefined &&
			matchesRule(route.paths, relative) &&
			!matchesRule(route.except ?? [], relative)
		);
	};
	const inSources = (file: string, name: RegExp) => {
		const [, checks, relative] = locateOwner(layout, file);
		return (checks.sources ?? []).some(
			(source) => relative.startsWith(source) && name.test(relative.slice(source.length))
		);
	};
	const shippedText = (file: string) => {
		const [, checks, relative] = locateOwner(layout, file);
		return (
			matchesRule(checks.shippedText ?? [], relative) || inSources(file, layout.sourceShippedText)
		);
	};
	const proseKind = (file: string): ProseKind | null =>
		proseKindForFile(file, localeCatalogFor(layout, file));
	return {
		isShippedText: shippedText,
		proseKind,
		routes: {
			misspell: (f: string) =>
				!CONFIG.misspell.ignore.some((i) => f.includes(i)) && routed('misspell')(f),
			'banned-patterns': (f: string) => inSources(f, BANNED_PATTERN_SOURCE) || shippedText(f),
			'literal-control-char': (f: string) => /\.(md|txt)$/.test(f) && !f.startsWith('scratch/'),
			'english-prose': (f: string) => proseKind(f) !== null,
			actionlint: (f: string) => ACTIONLINT_SOURCE.test(f),
			'knowledge-placement': (f: string) => matchesKnowledgeCandidate(knowledgePolicy, f),
			eslint: (f: string) => isJavaScriptSourceFile(f) && routed('eslint')(f),
			// svelteFiles is a subset of jsTsSvelteFiles, so this one predicate covers both
			'svelte-check': (f: string) => /\.(js|ts|svelte)$/.test(f) && routed('svelte-check')(f),
			'cli-types': routed('cli-types'),
			'skill-types': routed('skill-types'),
			'script-types': routed('script-types'),
			'infra-types': routed('infra-types'),
			convex: routed('convex')
		}
	} as const;
}

export type Routed = ReturnType<typeof routesOf>;
export type Routes = Routed['routes'];

export const CHECKOUT_ROUTED: Routed = routesOf(CHECKOUT_LAYOUT);
export const ROUTES: Routes = CHECKOUT_ROUTED.routes;

export type CheckId = keyof Routes | 'prettier';
export const CHECK_IDS: CheckId[] = [...(Object.keys(ROUTES) as Array<keyof Routes>), 'prettier'];
export const LINT_CHECKS: CheckId[] = [
	'misspell',
	'banned-patterns',
	'literal-control-char',
	'english-prose',
	'knowledge-placement',
	'actionlint',
	'prettier',
	'eslint'
];
export const TYPE_CHECKS: TypeCheck[] = [
	'svelte-check',
	'cli-types',
	'skill-types',
	'script-types',
	'infra-types',
	'convex'
];
