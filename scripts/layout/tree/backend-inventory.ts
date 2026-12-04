export const BACKEND_INVENTORY = `import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { specInventory } from './convex-goldens';
import { crons, isRecord, routes, tables } from './inventory-parsers';

const [directory] = process.argv.slice(2);
if (directory === undefined) throw new Error('Usage: bun backend-inventory.ts <backend directory>');
const root = path.resolve(directory);

function call(value: unknown, method: string, file: string): unknown {
	const target = isRecord(value) ? value[method] : undefined;
	if (typeof target !== 'function') throw new Error(\`\${file} default-exports no \${method}()\`);
	return Reflect.apply(target, value, []);
}

async function defaultExport(file: string): Promise<unknown> {
	const module: unknown = await import(pathToFileURL(path.join(root, file)).href);
	return isRecord(module) ? module.default : undefined;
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
