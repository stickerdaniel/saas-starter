import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SOURCE_FIXTURE_DIRECTORY } from './source-tree';
import en from '@repo/product-config/src/i18n/en.json';
import { FALLBACK_TRANSLATIONS } from '../src/lib/i18n/browser-translations.generated';

// Every translation key referenced as a string literal in code must exist in
// en.json — a missing key renders as the raw key string in production (the
// Tolgee <T> component, $t() and the Convex t() helper all fall back to the
// key itself). locale-parity.test.ts guarantees de/es/fr mirror en.json, so
// checking against en.json covers all locales.
//
// LIMITATION: this is regex-level extraction of LITERAL references only.
// Dynamic keys are silently skipped because they cannot be resolved
// statically: identifiers (keyName={item.translationKey}), ternaries
// (keyName={cond ? 'a' : 'b'}), template literals ($t(`a.${x}`)), and
// Svelte-interpolated attributes (keyName="pricing.features.free.{key}").

const SCAN_ROOT = path.resolve(import.meta.dirname, '../src');
const packageRoot = (manifest: string) => path.dirname(fileURLToPath(manifest));
const BACKEND_ROOT = packageRoot(import.meta.resolve('@repo/backend/testing/package.json'));
const SCAN_ROOTS = [
	SCAN_ROOT,
	path.join(packageRoot(import.meta.resolve('@repo/ui/testing/package.json')), 'src'),
	path.join(packageRoot(import.meta.resolve('@repo/product-config/testing/package.json')), 'src'),
	path.join(packageRoot(import.meta.resolve('@repo/emails/testing/package.json')), 'src'),
	path.join(packageRoot(import.meta.resolve('@repo/tooling/testing/package.json')), 'test-setup'),
	path.join(BACKEND_ROOT, 'confect'),
	path.join(BACKEND_ROOT, 'convex'),
	path.join(BACKEND_ROOT, 'convex-components'),
	path.join(BACKEND_ROOT, 'shared')
];
// src/i18n holds the locale JSON files themselves, not key references.
const EXCLUDED_PATHS = new Set([path.join(SCAN_ROOT, 'i18n')]);
const CONVEX_ROOTS = ['convex', 'confect'].map((dir) => path.join(BACKEND_ROOT, dir));
const inConvexRoot = (file: string) =>
	CONVEX_ROOTS.some((root) => file.startsWith(root + path.sep));

// <T keyName="..."> static attribute, plus the expression forms
// keyName={'...'} and keyName={"..."}.
const KEYNAME_ATTR = /keyName=(?:"([^"\n]*)"|\{\s*'([^'\n]*)'\s*\}|\{\s*"([^"\n]*)"\s*\})/g;

// Tolgee translate store: $t('key') / $t("key"). The key is the first
// argument; a params object may follow and the call may span lines.
const TOLGEE_T = /\$t\(\s*(?:'([^'\n]*)'|"([^"\n]*)")/g;

// Convex backend helper from src/lib/confect/i18n/translations.ts:
// t(locale, 'key', params?) — the key is the SECOND argument. The first
// argument is a locale literal ('de'), an identifier (locale, data.locale),
// or a single call (extractLocaleFromUrl(pageUrl)). The negative lookbehind
// keeps this from matching insert(, import(, $t(, foo.t( etc. Only applied
// under src/lib/convex/ and src/lib/confect/, where the helper is used.
const CONVEX_T =
	/(?<![\w$.])t\(\s*(?:['"][a-z]{2}['"]|[\w.$]+(?:\([^()]*\))?)\s*,\s*(?:'([^'\n]*)'|"([^"\n]*)")/g;

// One resolution rule for both runtimes: a key resolves only when its dot-path
// walks step by step to a string leaf. Tolgee (<T keyName>, $t) flattens nested
// JSON by joining keys with dots and the Convex t() helper walks the path
// directly; the two diverge only on flat dotted key names (e.g. "signup.title"
// living beside an "auth" object), which Tolgee flattens to the same string but
// the Convex walker would miss. locale-parity.test.ts forbids dotted key names
// at every depth, so en.json is purely nested and both runtimes agree — a
// single nested-leaf check covers every reference.

interface KeyRef {
	key: string;
	file: string;
	line: number;
}

function isScannable(file: string): boolean {
	if (file.endsWith('.test.ts') || file.endsWith('.spec.ts')) return false;
	// .ts also covers .svelte.ts rune modules.
	return file.endsWith('.svelte') || file.endsWith('.ts');
}

// Plain sorted fs walk — deterministic order, no glob dependency.
function walk(dir: string, out: string[] = []): string[] {
	const entries = fs
		.readdirSync(dir, { withFileTypes: true })
		.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			// _generated: Convex codegen and built email templates.
			// __fixtures__: test inputs, never application source.
			if (
				entry.name === '_generated' ||
				entry.name === SOURCE_FIXTURE_DIRECTORY ||
				EXCLUDED_PATHS.has(full)
			)
				continue;
			walk(full, out);
		} else if (entry.isFile() && isScannable(full) && !EXCLUDED_PATHS.has(full)) {
			out.push(full);
		}
	}
	return out;
}

function lineOfIndex(content: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index; i++) {
		if (content.charCodeAt(i) === 10) line++;
	}
	return line;
}

function extractRefs(content: string, file: string, patterns: RegExp[]): KeyRef[] {
	const refs: KeyRef[] = [];
	for (const pattern of patterns) {
		for (const match of content.matchAll(pattern)) {
			const key = match.slice(1).find((group) => group !== undefined);
			if (key === undefined || key === '') continue;
			// Svelte attribute interpolation (keyName="a.{key}") is dynamic.
			if (key.includes('{') || key.includes('}')) continue;
			refs.push({ key, file, line: lineOfIndex(content, match.index) });
		}
	}
	return refs;
}

function collectKeyRefs(): KeyRef[] {
	const refs: KeyRef[] = [];
	for (const file of SCAN_ROOTS.flatMap((root) => walk(root))) {
		const content = fs.readFileSync(file, 'utf-8');
		const patterns: RegExp[] = [KEYNAME_ATTR, TOLGEE_T];
		if (inConvexRoot(file)) patterns.push(CONVEX_T);
		refs.push(...extractRefs(content, path.relative(process.cwd(), file), patterns));
	}
	return refs;
}

// Every full key name that resolves to a string leaf: nested object keys joined
// with dots, leaves must be strings. A path that ends on a nested object is as
// broken as a missing one.
function flattenLeafKeys(value: unknown, prefix: string, out: Set<string>): Set<string> {
	if (typeof value === 'string') {
		out.add(prefix);
	} else if (value !== null && typeof value === 'object') {
		for (const [key, child] of Object.entries(value)) {
			flattenLeafKeys(child, prefix ? `${prefix}.${key}` : key, out);
		}
	}
	return out;
}

describe('i18n used keys', () => {
	const refs = collectKeyRefs();

	it('finds literal key references in src', () => {
		// Sanity floor: the repo has hundreds of literal references. If the walk
		// or the regexes break, this fails instead of the main assertion passing
		// vacuously on an empty set.
		expect(refs.length).toBeGreaterThan(100);
	});

	it('every literal key reference resolves to a string leaf in en.json', () => {
		const validKeys = flattenLeafKeys(en, '', new Set<string>());
		const missing = refs.filter((ref) => !validKeys.has(ref.key));
		const report = missing.map((ref) => `${ref.key} (${ref.file}:${ref.line})`).join('\n');
		expect(missing.length, `Keys referenced in code but missing from en.json:\n${report}`).toBe(0);
	});

	it('every literal key reference outside the backend is in the browser catalogue', () => {
		const browserKeys = flattenLeafKeys(FALLBACK_TRANSLATIONS.en, '', new Set<string>());
		const missing = refs.filter(
			(ref) => !inConvexRoot(path.resolve(ref.file)) && !browserKeys.has(ref.key)
		);
		expect(
			missing.map((ref) => `${ref.key} (${ref.file}:${ref.line})`),
			'Pages load no mail texts: put a text for a page outside the section "email" of en.json, then run `bun run --filter @repo/web i18n:sync`'
		).toEqual([]);
	});
});
