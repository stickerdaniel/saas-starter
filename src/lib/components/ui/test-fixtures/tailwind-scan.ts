import { readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { compile, type Resolver } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import postcss from 'postcss';
import { FLAT_TREE, inPathSets } from '../../../../../scripts/path-sets.ts';

export const primitivesDirectory = resolve(import.meta.dirname, '..');
const checkout = realpathSync(resolve(primitivesDirectory, '../../../..'));

export interface StylesheetScan {
	files: Set<string>;
	candidates: Set<string>;
}

interface StylesheetOptions {
	css?: string;
	customCssResolver?: Resolver;
}

const compileStylesheet = (
	entry: string,
	{ css = readFileSync(entry, 'utf8'), customCssResolver }: StylesheetOptions
) => compile(css, { base: dirname(entry), from: entry, onDependency: () => {}, customCssResolver });

export async function scanStylesheet(
	entry: string,
	options: StylesheetOptions = {}
): Promise<StylesheetScan> {
	const compiler = await compileStylesheet(entry, options);
	const root =
		compiler.root === 'none'
			? []
			: [{ ...(compiler.root ?? { base: dirname(entry), pattern: '**/*' }), negated: false }];
	const scanner = new Scanner({ sources: [...root, ...compiler.sources] });
	const candidates = new Set(scanner.scan());
	return { files: new Set(scanner.files.map((file) => realpathSync(file))), candidates };
}

export async function buildStylesheet(
	entry: string,
	candidates: Iterable<string>,
	options: StylesheetOptions = {}
): Promise<string> {
	const compiler = await compileStylesheet(entry, options);
	return compiler.build([...new Set(candidates)].sort());
}

export async function missingPrimitiveCandidates({ candidates }: StylesheetScan) {
	const primitives = await scanStylesheet(resolve(primitivesDirectory, 'primitives.css'));
	return [...primitives.candidates].filter((candidate) => !candidates.has(candidate));
}

const repositoryPath = (file: string) => relative(checkout, file);
const isTestSource = (file: string) => inPathSets(FLAT_TREE, repositoryPath(file), ['tests']);

export const testSourcesIn = ({ files }: StylesheetScan): string[] =>
	[...files].filter(isTestSource).map(repositoryPath);

const candidatesOf = (file: string) =>
	new Scanner({ sources: [] }).scanFiles([
		{ content: readFileSync(file, 'utf8'), extension: extname(file).slice(1) }
	]);

export interface ExcludedSources {
	outsideTests: string[];
	reproducesCssWithoutExclusions: boolean;
	changeCss: string[];
}

export async function excludedSources(
	entry: string,
	keptExclusions: readonly string[] = []
): Promise<ExcludedSources> {
	const root = postcss.parse(readFileSync(entry, 'utf8'), { from: entry });
	root.walkAtRules('source', (rule) => {
		if (rule.params.startsWith('not ') && !keptExclusions.includes(rule.params)) rule.remove();
	});
	const withoutExclusions = { css: root.toString() };
	const scan = await scanStylesheet(entry);
	const unexcluded = await scanStylesheet(entry, withoutExclusions);
	const excluded = [...unexcluded.files].filter((file) => !scan.files.has(file));
	const outsideTests = excluded.filter((file) => !isTestSource(file));
	const buildWith = (files: readonly string[]) =>
		buildStylesheet(entry, [...scan.candidates, ...files.flatMap(candidatesOf)]);
	const changeCss =
		(await buildWith(outsideTests)) === (await buildWith([]))
			? []
			: await filesAddingCss(entry, scan.candidates, outsideTests);
	return {
		outsideTests: outsideTests.map(repositoryPath),
		reproducesCssWithoutExclusions:
			(await buildWith(excluded)) ===
			(await buildStylesheet(entry, unexcluded.candidates, withoutExclusions)),
		changeCss: changeCss.map(repositoryPath)
	};
}

async function filesAddingCss(
	entry: string,
	candidates: ReadonlySet<string>,
	files: readonly string[]
) {
	const compiler = await compileStylesheet(entry, {});
	let css = compiler.build([...candidates]);
	const adding: string[] = [];
	for (const file of files) {
		const next = compiler.build(candidatesOf(file));
		if (next !== css) adding.push(file);
		css = next;
	}
	return adding;
}
