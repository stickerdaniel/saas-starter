import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tempDir } from './temp-dirs.ts';

const WEB_NODE_MODULES = path.resolve(import.meta.dir, '../../apps/web/node_modules');
const FIXTURES = path.resolve(import.meta.dir, '../.kit-fixtures');

export async function makeKitProject(): Promise<string> {
	const root = await tempDir('kit-', FIXTURES);
	const files: Record<string, string> = {
		'package.json': JSON.stringify({ name: 'kit-fixture', private: true, type: 'module' }),
		'src/app.html':
			'<!doctype html><html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>',
		'src/routes/+page.svelte': '<h1>fixture</h1>',
		'src/routes/probe/+server.js':
			'export const GET = ({ url }) => {\n\tconst requestedPathnameMarker = url.pathname;\n\treturn new Response(requestedPathnameMarker);\n};\n'
	};
	for (const [file, content] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await fs.writeFile(path.join(root, file), content);
	}
	const nodeModules = path.join(root, 'node_modules');
	await fs.mkdir(nodeModules);
	for (const entry of await fs.readdir(WEB_NODE_MODULES)) {
		if (entry.startsWith('$') || entry.startsWith('.vite')) continue;
		await fs.symlink(path.join(WEB_NODE_MODULES, entry), path.join(nodeModules, entry));
	}
	return root;
}
