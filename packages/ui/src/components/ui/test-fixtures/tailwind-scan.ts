import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, relative, resolve, sep } from 'node:path';
import { compile, type Resolver } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { inPathSets, type Tree } from '@repo/tooling/src/path-sets.ts';

export const primitivesDirectory = resolve(import.meta.dirname, '..');
const checkout = realpathSync(resolve(primitivesDirectory, '../../../../..'));

export interface StylesheetScan {
	files: Set<string>;
	candidates: Set<string>;
}

type Source = Awaited<ReturnType<typeof compile>>['sources'][number];

interface StylesheetOptions {
	customCssResolver?: Resolver;
	keepSource?: (source: Source) => boolean;
}

const compileStylesheet = (entry: string, customCssResolver?: Resolver) =>
	compile(readFileSync(entry, 'utf8'), {
		base: dirname(entry),
		from: entry,
		onDependency: () => {},
		customCssResolver
	});

export async function scanStylesheet(
	entry: string,
	{ customCssResolver, keepSource = () => true }: StylesheetOptions = {}
): Promise<StylesheetScan> {
	const compiler = await compileStylesheet(entry, customCssResolver);
	const root =
		compiler.root === 'none'
			? []
			: [{ ...(compiler.root ?? { base: dirname(entry), pattern: '**/*' }), negated: false }];
	const scanner = new Scanner({ sources: [...root, ...compiler.sources.filter(keepSource)] });
	const candidates = new Set(scanner.scan());
	return { files: new Set(scanner.files.map((file) => realpathSync(file))), candidates };
}

export async function buildStylesheet(entry: string, candidates: Iterable<string>) {
	const compiler = await compileStylesheet(entry);
	return compiler.build([...new Set(candidates)].sort());
}

const repositoryPath = (file: string) => relative(checkout, file).split(sep).join('/');
const WORKSPACES: Tree = {
	layout: 'workspace',
	workspaces: [
		'apps/web/',
		'packages/backend/',
		'packages/ui/',
		'packages/emails/',
		'packages/product-config/',
		'packages/tooling/',
		'packages/eslint-plugin/',
		'packages/create-saas-starter/'
	]
};
const isTestSource = (file: string) => inPathSets(WORKSPACES, repositoryPath(file), ['tests']);

export const testSourcesIn = ({ files }: StylesheetScan): string[] =>
	[...files].filter(isTestSource).map(repositoryPath);

const candidatesOf = (file: string) =>
	new Scanner({ sources: [] }).scanFiles([
		{ content: readFileSync(file, 'utf8'), extension: extname(file).slice(1) }
	]);

export function missingPrimitiveCandidates({ candidates }: StylesheetScan): string[] {
	const directory = { base: primitivesDirectory, pattern: '**/*', negated: false };
	const everyFile = new Scanner({ sources: [directory] });
	everyFile.scan();
	const testSources = everyFile.files
		.filter((file) => isTestSource(realpathSync(file)))
		.map((file) => {
			const pattern = basename(file);
			if (!/^[\w.+-]+$/.test(pattern))
				throw new Error(
					`${repositoryPath(file)}: the name of a test file here holds letters, digits and _ . + - only`
				);
			return { base: dirname(file), pattern, negated: true };
		});
	const production = new Scanner({ sources: [directory, ...testSources] });
	return production.scan().filter((candidate) => !candidates.has(candidate));
}

export interface ExcludedSources {
	outsideTests: string[];
	reproducesCssWithoutExclusions: boolean;
	cssEqual: boolean;
	changeCss: string[];
}

export async function excludedSources(
	entry: string,
	keptExclusions: ReadonlyArray<Pick<Source, 'base' | 'pattern'>> = []
): Promise<ExcludedSources> {
	const scan = await scanStylesheet(entry);
	const unexcluded = await scanStylesheet(entry, {
		keepSource: ({ negated, base, pattern }) =>
			!negated || keptExclusions.some((kept) => kept.base === base && kept.pattern === pattern)
	});
	const excluded = [...unexcluded.files].filter((file) => !scan.files.has(file));
	const outsideTests = excluded.filter((file) => !isTestSource(file));
	const buildWith = (files: readonly string[]) =>
		buildStylesheet(entry, [...scan.candidates, ...files.flatMap(candidatesOf)]);
	const css = await buildWith([]);
	const cssEqual = (await buildWith(outsideTests)) === css;
	const changeCss: string[] = [];
	if (!cssEqual)
		for (const file of outsideTests) if ((await buildWith([file])) !== css) changeCss.push(file);
	return {
		outsideTests: outsideTests.map(repositoryPath),
		reproducesCssWithoutExclusions:
			(await buildWith(excluded)) === (await buildStylesheet(entry, unexcluded.candidates)),
		cssEqual,
		changeCss: changeCss.map(repositoryPath)
	};
}
