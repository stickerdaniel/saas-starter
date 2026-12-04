/** Backend function and table names by kind, as the backend inventory reader prints them. */
export type Inventory = Readonly<Record<string, readonly string[]>>;

/** Each entry `expected` names and `actual` lacks, then each entry `actual` adds, per kind. */
export function inventoryViolations(expected: Inventory, actual: Inventory): string[] {
	return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].flatMap((kind) => {
		const present = new Set(actual[kind]);
		const wanted = new Set(expected[kind]);
		return [
			...[...wanted]
				.filter((entry) => !present.has(entry))
				.map((entry) => `missing ${kind}\t${entry}`),
			...[...present]
				.filter((entry) => !wanted.has(entry))
				.map((entry) => `extra ${kind}\t${entry}`)
		];
	});
}
