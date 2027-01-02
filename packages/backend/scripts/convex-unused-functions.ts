import path from 'node:path';
import { identifiersIn, namespaceReferencesIn } from './convex-references';
import type { Visibility } from './convex-surface';

export type SpecName = { group: string; name: string; visibility: Visibility };
export type Source = { file: string; source: string };

const USAGE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.svelte']);
const IGNORED_GROUPS = ['tests', 'localDev'];
const MODULE_HANDOFF = /\b(api|internal)\.((?:[A-Za-z0-9_]+\.)*[A-Za-z0-9_]+)\b(?![\w$.(])/g;
/** `const { rename, remove: drop } = api.notes`. A rest element hands over the whole module. */
const DESTRUCTURED_MODULE =
	/\{([^{}.]*)\}\s*=\s*(api|internal)\.((?:[A-Za-z0-9_]+\.)*[A-Za-z0-9_]+)\b(?![\w$.(])/g;
const REFS_IMPORT =
	/\bimport\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]*_generated\/refs(?:\.[jt]s)?['"]/g;

export function countsAsUsage(file: string): boolean {
	return (
		USAGE_EXTENSIONS.has(path.extname(file)) &&
		!file.split('/').includes('_generated') &&
		!file.startsWith('apps/web/e2e/') &&
		!file.endsWith('.test.ts')
	);
}

function escaped(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function refIdentifiersIn(source: string): string[] {
	return [...source.matchAll(REFS_IMPORT)].flatMap(([, binding]) =>
		[
			...source.matchAll(
				new RegExp(
					`(?<![\\w$.])${escaped(binding!)}\\.(?:public|internal)\\.((?:\\w+\\.)+\\w+)`,
					'g'
				)
			)
		].map(([, chain]) => {
			const parts = chain!.split('.');
			const name = parts.pop();
			return `${parts.join('/')}:${name}`;
		})
	);
}

export function unusedFunctions(
	functions: readonly SpecName[],
	sources: readonly Source[]
): string[] {
	const used = new Set<string>();
	const handedOver: Array<{ visibility: Visibility; prefix: string }> = [];
	const handOver = (root: string, prefix: string) =>
		handedOver.push({ visibility: root === 'api' ? 'public' : 'internal', prefix });
	for (const { file, source } of sources) {
		if (!countsAsUsage(file)) continue;
		for (const { identifier } of identifiersIn(source, file)) used.add(identifier);
		for (const identifier of refIdentifiersIn(source)) used.add(identifier);
		for (const { visibility, prefix } of namespaceReferencesIn(source, file)) {
			handedOver.push({ visibility, prefix: `${prefix}/` });
		}
		const handoffs = source.replace(
			DESTRUCTURED_MODULE,
			(_match, names: string, root: string, chain: string) => {
				const module = chain.replaceAll('.', '/');
				for (const entry of names.split(',')) {
					const name = entry.split(':')[0]!.trim();
					if (name === '') continue;
					used.add(`${module}:${name}`);
					handOver(root, `${module}/${name}/`);
				}
				return '';
			}
		);
		for (const [, root, chain] of handoffs.matchAll(MODULE_HANDOFF)) {
			handOver(root!, `${chain!.replaceAll('.', '/')}/`);
		}
	}
	const below = (group: string, prefixes: readonly string[]) =>
		prefixes.some((prefix) => `${group}/`.startsWith(prefix));
	return functions
		.filter(
			({ group }) =>
				!below(
					group,
					IGNORED_GROUPS.map((ignored) => `${ignored}/`)
				)
		)
		.filter(
			({ group, visibility }) =>
				!below(
					group,
					handedOver
						.filter((module) => module.visibility === visibility)
						.map(({ prefix }) => prefix)
				)
		)
		.map(({ group, name }) => `${group}:${name}`)
		.filter((identifier) => !used.has(identifier))
		.sort();
}
