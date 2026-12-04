import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';

export interface CssPackageInput {
	directive: '@import' | '@plugin';
	specifier: string;
	packageName: string;
	file: string;
}

export interface RepositoryStylePackage {
	name: string;
	directory: string;
}

/** The package a bare CSS specifier names, or null for relative, absolute, or URL inputs. */
export function cssPackageName(specifier: string): string | null {
	if (/^(?:[./#~]|[a-z][a-z0-9+.-]*:)/i.test(specifier)) return null;
	const segments = specifier.split('/');
	if (specifier.startsWith('@'))
		return segments.length >= 2 ? segments.slice(0, 2).join('/') : null;
	return segments[0] || null;
}

function cssFiles(directory: string): string[] {
	let entries;
	try {
		entries = readdirSync(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries.flatMap((entry) => {
		if (entry.name.startsWith('.') || entry.name === 'node_modules') return [];
		const file = path.join(directory, entry.name);
		if (entry.isDirectory()) return cssFiles(file);
		return entry.isFile() && entry.name.endsWith('.css') ? [file] : [];
	});
}

/**
 * Package-valued `@import` and `@plugin` directives in authored CSS. Vite's
 * module graph does not report packages that Tailwind inlines from CSS, so these
 * are matched against the configured extraPackages instead. `@source` only
 * steers class scanning and ships no package code, so it is ignored.
 */
export function findCssPackageInputs(
	root: string,
	directories: readonly string[],
	repositoryStylePackages: readonly RepositoryStylePackage[] = []
): CssPackageInput[] {
	const files = directories.flatMap((directory) => cssFiles(path.resolve(root, directory)).sort());
	for (const declared of repositoryStylePackages) {
		const declaredFiles = cssFiles(path.resolve(root, declared.directory)).sort();
		if (!declaredFiles.length) {
			throw new Error(
				`${declared.name} declares ${declared.directory} as its stylesheet directory, which holds no .css file.`
			);
		}
		files.push(...declaredFiles);
	}
	const repositoryPackages = new Set(repositoryStylePackages.map((declared) => declared.name));
	return files
		.flatMap((file) => packageInputs(root, file))
		.filter((input) => !repositoryPackages.has(input.packageName));
}

function packageInputs(root: string, file: string): CssPackageInput[] {
	const inputs: CssPackageInput[] = [];
	postcss.parse(readFileSync(file, 'utf8'), { from: file }).walkAtRules((rule) => {
		if (rule.name !== 'import' && rule.name !== 'plugin') return;
		const [first] = valueParser(rule.params).nodes;
		if (first?.type !== 'string') return;
		const packageName = cssPackageName(first.value);
		if (!packageName) return;
		inputs.push({
			directive: `@${rule.name}`,
			specifier: first.value,
			packageName,
			file: path.relative(root, file).replaceAll('\\', '/')
		});
	});
	return inputs;
}

export function cssInputProblems(
	inputs: readonly CssPackageInput[],
	extraPackages: ReadonlyArray<{ name: string; components: readonly string[] }>,
	configFileName: string,
	directories: readonly string[]
): string[] {
	const covered = new Set(extraPackages.map((entry) => entry.name));
	const named = new Set(inputs.map((input) => input.packageName));
	const uncovered = inputs
		.filter((input) => !covered.has(input.packageName))
		.map(
			(input) =>
				`${input.packageName} [styles]\n  ${input.file} has \`${input.directive} '${input.specifier}'\`, which ships package code through CSS that the bundle graph cannot see.\n  Fix: add { "name": "${input.packageName}", "components": ["styles"] } to extraPackages in ${configFileName}.`
		);
	const unused = extraPackages
		.filter((entry) => entry.components.includes('styles') && !named.has(entry.name))
		.map((entry) => {
			const removal = entry.components.every((component) => component === 'styles')
				? 'its entry'
				: 'its styles component';
			return `${entry.name} [styles]\n  extraPackages in ${configFileName} lists ${entry.name} with the styles component, but no stylesheet in ${directories.join(', ')} names it in a quoted \`@import\` or \`@plugin\`.\n  Fix: scan the directory whose stylesheets import ${entry.name}, or remove ${removal} from ${configFileName}.`;
		});
	return [...uncovered, ...unused];
}

/**
 * Resolve Kit's service worker entry with the forms Kit accepts: an explicit
 * file, an extensionless stem with .js or .ts, or a directory with index.js or
 * index.ts. Returns the existing entry or null.
 */
export function findServiceWorkerEntry(entry: string): string | null {
	if (existsSync(entry)) {
		if (statSync(entry).isFile()) return entry;
		for (const index of ['index.js', 'index.ts']) {
			const candidate = path.join(entry, index);
			if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
		}
	}
	const directory = path.dirname(entry);
	const base = path.basename(entry);
	let names: string[];
	try {
		names = readdirSync(directory);
	} catch {
		return null;
	}
	const found = names.find(
		(name) =>
			name.replace(/\.(js|ts)$/, '') === base && statSync(path.join(directory, name)).isFile()
	);
	return found ? path.join(directory, found) : null;
}
