/**
 * Post-build checks on SvelteKit's prerendered output, for every adapter.
 *
 * Every supported adapter serves prerendered files before SvelteKit hooks run, so a
 * prerendered marketing or docs page silently loses what the hooks add to it: the Markdown
 * variant for `Accept: text/markdown`, the failed-verification message, and the
 * revalidating cache policy. Those routes must stay server-rendered.
 *
 * The docs fixture app builds with a fixture catalog whose pages carry
 * `DOCS_FIXTURE_MARKER`. An ordinary build that holds the marker shipped the fixture.
 *
 * Prerendering without `paths.origin` renders absolute URLs against SvelteKit's
 * placeholder origin, which would ship to visitors and crawlers as broken links.
 *
 * A client stylesheet that reaches the inline threshold is linked instead of
 * inlined, silently. That only costs first paint, so it warns without failing.
 *
 * A client script that no output file names is never loaded, yet every deploy
 * uploads it. The bundler emits one when it splits a dynamic import into a chunk
 * before it folds away the gate around that import.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { SUPPORTED_LANGUAGE_CODES } from '../src/lib/i18n/language-codes.generated.js';
import { PUBLIC_MARKETING_ROUTES } from '../src/lib/marketing/public-routes';
import { INLINE_STYLE_THRESHOLD } from './inline-styles';
import { MODULE_GRAPH_FILE } from './module-graph-plugin';

export const DOCS_FIXTURE_MARKER = 'saas-starter-docs-fixture-6f1d3a';

function filesBelow(root: string): string[] {
	if (!fs.existsSync(root)) return [];
	return fs
		.readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => path.join(entry.parentPath, entry.name));
}

export function findPrerenderOriginPlaceholders(outDir: string): string[] {
	if (!fs.existsSync(outDir)) return [];
	const matches: string[] = [];
	const stack = [outDir];
	while (stack.length > 0) {
		const current = stack.pop()!;
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			const entryPath = path.join(current, entry.name);
			if (entry.isDirectory()) {
				stack.push(entryPath);
			} else if (/\.(?:html|txt|xml)$/.test(entry.name)) {
				const source = fs.readFileSync(entryPath, 'utf-8');
				if (source.includes('http://sveltekit-prerender')) matches.push(entryPath);
			}
		}
	}
	return matches;
}

export function findPrerenderedNegotiatedMarketingPages(outDir: string): string[] {
	const matches: string[] = [];
	for (const language of SUPPORTED_LANGUAGE_CODES) {
		for (const route of PUBLIC_MARKETING_ROUTES) {
			const relative = `${language}${route.pathSuffix}`;
			for (const candidate of [`${relative}.html`, path.join(relative, 'index.html')]) {
				const file = path.join(outDir, candidate);
				if (fs.existsSync(file)) matches.push(file);
			}
		}
	}
	return matches;
}

export function findPrerenderedDocsFiles(prerenderedDir: string): string[] {
	const docsPath = new RegExp(
		`^(?:pages|dependencies)/(?:(?:${SUPPORTED_LANGUAGE_CODES.join('|')})/)?docs(?:\\.html|\\.md|/)`
	);
	return filesBelow(prerenderedDir).filter((file) =>
		docsPath.test(path.relative(prerenderedDir, file).split(path.sep).join('/'))
	);
}

export function findDocsFixtureMarker(outputDir: string): string[] {
	return filesBelow(outputDir).filter(
		(file) =>
			/\.(?:[cm]?js|json|map|html|md|txt|xml)$/.test(file) &&
			fs.readFileSync(file, 'utf-8').includes(DOCS_FIXTURE_MARKER)
	);
}

/**
 * Build records that list every emitted chunk, loaded or not. They describe the
 * build for tooling and load nothing, so a mention there is no reference. The
 * `stats.html` reports come from an `ANALYZE=true` build.
 */
const BUILD_RECORDS = [
	'client/.vite/manifest.json',
	'server/.vite/manifest.json',
	'client/stats.html',
	'server/stats.html',
	MODULE_GRAPH_FILE
];

/**
 * Client scripts no output file can load: none names them except a build record
 * or another such script.
 */
export function findUnreferencedClientScripts(outputDir: string): string[] {
	const records = new Set(BUILD_RECORDS.map((record) => path.join(outputDir, record)));
	const namedScripts = new Map(
		filesBelow(outputDir)
			.filter((file) => /\.(?:[cm]?js|json|html|css|webmanifest)$/.test(file) && !records.has(file))
			.map((file) => [
				file,
				new Set(
					fs
						.readFileSync(file, 'utf-8')
						.split(/[^\w.-]+/)
						.filter((token) => token.endsWith('.js'))
				)
			])
	);
	const clientDir = path.join(outputDir, 'client') + path.sep;
	const scripts = [...namedScripts.keys()].filter(
		(file) => file.startsWith(clientDir) && file.endsWith('.js')
	);
	const unreferenced = new Set<string>();
	for (let grew = true; grew;) {
		grew = false;
		for (const script of scripts) {
			if (unreferenced.has(script)) continue;
			const name = path.basename(script);
			const loaded = [...namedScripts].some(
				([file, names]) => file !== script && !unreferenced.has(file) && names.has(name)
			);
			if (!loaded) {
				unreferenced.add(script);
				grew = true;
			}
		}
	}
	return [...unreferenced];
}

/**
 * Bundled client stylesheets SvelteKit links instead of inlining, with their length.
 * Only stylesheets in Vite's client manifest qualify; CSS copied from `static/` is
 * always linked, whatever the threshold.
 */
export function findLinkedStylesheets(
	clientDir: string,
	threshold: number
): Array<{ file: string; length: number }> {
	const manifestPath = path.join(clientDir, '.vite/manifest.json');
	if (!fs.existsSync(manifestPath)) return [];
	const manifest: Record<string, { file: string; css?: string[]; assets?: string[] }> = JSON.parse(
		fs.readFileSync(manifestPath, 'utf-8')
	);
	const stylesheets = new Set(
		Object.values(manifest)
			.flatMap((chunk) => [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])])
			.filter((file) => file.endsWith('.css'))
	);
	return (
		[...stylesheets]
			// SvelteKit compares the string length, not the byte size.
			.map((file) => ({
				file,
				length: fs.readFileSync(path.join(clientDir, file), 'utf-8').length
			}))
			.filter(({ length }) => length >= threshold)
	);
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			'output-root': { type: 'string', default: '.svelte-kit/output' },
			'docs-fixture': { type: 'boolean', default: false }
		}
	});
	const outputDir = path.resolve(values['output-root']);
	const negotiatedPrerenderFiles = [
		...findPrerenderedNegotiatedMarketingPages(path.join(outputDir, 'prerendered/pages')),
		...findPrerenderedDocsFiles(path.join(outputDir, 'prerendered'))
	];
	if (negotiatedPrerenderFiles.length > 0) {
		console.error(
			`[check-build-output] Negotiated marketing or docs routes were prerendered and would bypass SvelteKit hooks on supported adapters:\n${negotiatedPrerenderFiles.join('\n')}`
		);
		process.exit(1);
	}
	if (!values['docs-fixture']) {
		const fixtureFiles = findDocsFixtureMarker(outputDir);
		if (fixtureFiles.length > 0) {
			console.error(
				`[check-build-output] The build holds the docs fixture catalog. Build it only through scripts/docs-fixture.ts, which swaps the catalog module in a build of its own:\n${fixtureFiles.join('\n')}`
			);
			process.exit(1);
		}
	}
	const placeholderFiles = findPrerenderOriginPlaceholders(path.join(outputDir, 'prerendered'));
	if (placeholderFiles.length > 0) {
		console.error(
			`[check-build-output] Prerendered output contains the SvelteKit placeholder origin:\n${placeholderFiles.join('\n')}`
		);
		process.exit(1);
	}
	const unreferencedScripts = findUnreferencedClientScripts(outputDir);
	if (unreferencedScripts.length > 0) {
		console.error(
			`[check-build-output] No output file loads these client scripts. Gate each dynamic import that should vanish on a literal the bundler sees, such as a Vite \`define\`, not on a constant imported from another module:\n${unreferencedScripts.join('\n')}`
		);
		process.exit(1);
	}
	for (const { file, length } of findLinkedStylesheets(
		path.join(outputDir, 'client'),
		INLINE_STYLE_THRESHOLD
	)) {
		console.warn(
			`[check-build-output] ${file} has ${length} characters, at or above the inline threshold of ${INLINE_STYLE_THRESHOLD} in scripts/inline-styles.ts, so pages link it instead of inlining it. Shrink the stylesheet or raise the threshold.`
		);
	}
	console.log('[check-build-output] Prerendered output passed.');
}
