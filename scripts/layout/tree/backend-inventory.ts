export const BACKEND_INVENTORY = `import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { specInventory } from './convex-goldens';

const [directory] = process.argv.slice(2);
if (directory === undefined) throw new Error('Usage: bun backend-inventory.ts <backend directory>');
const root = path.resolve(directory);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === 'object' && value !== null;
}

function call(value: unknown, method: string, file: string): unknown {
	const target = isRecord(value) ? value[method] : undefined;
	if (typeof target !== 'function') throw new Error(\`\${file} default-exports no \${method}()\`);
	return Reflect.apply(target, value, []);
}

async function defaultExport(file: string): Promise<unknown> {
	const module: unknown = await import(pathToFileURL(path.join(root, file)).href);
	return isRecord(module) ? module.default : undefined;
}

function tables(exported: unknown): string[] {
	const schema: unknown = JSON.parse(String(exported));
	const listed = isRecord(schema) ? schema.tables : undefined;
	if (!Array.isArray(listed)) throw new Error('convex/schema.ts exports no table list');
	return listed.flatMap((table: unknown) => {
		if (!isRecord(table)) return [];
		const name = String(table.tableName);
		const indexes = Object.values(table).flatMap((group) =>
			Array.isArray(group)
				? group.flatMap((index: unknown) =>
						isRecord(index) ? [\`\${name} \${String(index.indexDescriptor)}\`] : []
					)
				: []
		);
		return [name, ...indexes];
	});
}

function crons(value: unknown): string[] {
	const jobs = isRecord(value) ? value.crons : undefined;
	if (!isRecord(jobs)) throw new Error('convex/crons.ts default-exports no cron jobs');
	return Object.entries(jobs).map(
		([name, job]) => \`\${name} \${isRecord(job) ? String(job.name) : String(job)}\`
	);
}

function routes(listed: unknown): string[] {
	if (!Array.isArray(listed)) throw new Error('convex/http.ts lists no routes');
	return listed.map((route: unknown) =>
		Array.isArray(route) ? \`\${String(route[1])} \${String(route[0])}\` : String(route)
	);
}

const inventory = {
	functions: (await specInventory(root)).map(
		({ group, name, visibility, kind }) => \`\${group}:\${name} \${visibility} \${kind}\`
	),
	tables: tables(call(await defaultExport('convex/schema.ts'), 'export', 'convex/schema.ts')),
	routes: routes(call(await defaultExport('convex/http.ts'), 'getRoutes', 'convex/http.ts')),
	crons: crons(await defaultExport('convex/crons.ts'))
};

console.log(
	JSON.stringify(
		Object.fromEntries(Object.entries(inventory).map(([key, entries]) => [key, entries.sort()]))
	)
);
`;
