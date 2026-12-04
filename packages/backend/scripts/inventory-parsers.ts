export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === 'object' && value !== null;
}

/** Each table of an exported Convex schema, then each of its indexes as `<table> <index>`. */
export function tables(exported: unknown): string[] {
	const schema: unknown = JSON.parse(String(exported));
	const listed = isRecord(schema) ? schema.tables : undefined;
	if (!Array.isArray(listed)) throw new Error('convex/schema.ts exports no table list');
	return listed.flatMap((table: unknown) => {
		if (!isRecord(table)) return [];
		const name = String(table.tableName);
		const indexes = Object.values(table).flatMap((group) =>
			Array.isArray(group)
				? group.flatMap((index: unknown) =>
						isRecord(index) ? [`${name} ${String(index.indexDescriptor)}`] : []
					)
				: []
		);
		return [name, ...indexes];
	});
}

/** Each cron job as `<name> <function>`. */
export function crons(value: unknown): string[] {
	const jobs = isRecord(value) ? value.crons : undefined;
	if (!isRecord(jobs)) throw new Error('convex/crons.ts default-exports no cron jobs');
	return Object.entries(jobs).map(
		([name, job]) => `${name} ${isRecord(job) ? String(job.name) : String(job)}`
	);
}

/** Each HTTP route as `<method> <path>`. */
export function routes(listed: unknown): string[] {
	if (!Array.isArray(listed)) throw new Error('convex/http.ts lists no routes');
	return listed.map((route: unknown) =>
		Array.isArray(route) ? `${String(route[1])} ${String(route[0])}` : String(route)
	);
}
