const CATALOG_ENTRY = /^\.\/src\/i18n\/[^/]+\.json$/;

/** The product-config manifest with one export per locale catalog and its other exports kept. */
export function renderManifest(current: string, codes: readonly string[]): string {
	const manifest = JSON.parse(current) as { exports?: Record<string, string> };
	const kept = Object.entries(manifest.exports ?? {}).filter(([key]) => !CATALOG_ENTRY.test(key));
	const catalogs = codes.map((code): [string, string] => [
		`./src/i18n/${code}.json`,
		`./src/i18n/${code}.json`
	]);
	manifest.exports = Object.fromEntries(
		[...kept, ...catalogs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
	);
	return `${JSON.stringify(manifest, null, '\t')}\n`;
}
