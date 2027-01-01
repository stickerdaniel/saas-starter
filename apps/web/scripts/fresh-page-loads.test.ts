import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, type Plugin } from 'vite';
import { expect, it, onTestFinished } from 'vitest';
import { freshPageLoads } from './fresh-page-loads';

/** Answers every request with the page module, as SvelteKit does at the end of the middlewares. */
const pages: Plugin = {
	name: 'pages',
	configureServer: (server) => () => {
		server.middlewares.use(async (_request, response) => {
			const { text, evaluation } = await server.ssrLoadModule('/page.js');
			response.end(JSON.stringify({ text, evaluation }));
		});
	}
};

/** A site whose words live outside the Vite root, on a server whose watcher reports nothing. */
async function serveSite() {
	const repository = mkdtempSync(path.join(tmpdir(), 'fresh-page-loads-'));
	const root = path.join(repository, 'web');
	const words = path.join(repository, 'words.json');
	const write = (text: string) => writeFileSync(words, JSON.stringify({ text }));
	mkdirSync(root);
	write('old words');
	writeFileSync(
		path.join(root, 'page.js'),
		"import words from '../words.json';\nexport const { text } = words;\nexport const evaluation = Math.random();\n"
	);
	const server = await createServer({
		configFile: false,
		root,
		logLevel: 'silent',
		appType: 'custom',
		optimizeDeps: { noDiscovery: true },
		server: { host: '127.0.0.1', port: 0, watch: null, ws: false },
		plugins: [pages, freshPageLoads()]
	});
	onTestFinished(async () => {
		await server.close();
		rmSync(repository, { recursive: true, force: true });
	});
	await server.listen();
	const origin = server.resolvedUrls!.local[0]!;
	const load = async (): Promise<{ text: string; evaluation: number }> =>
		(await fetch(origin)).json();
	const replace = (text: string) => {
		rmSync(words);
		write(text);
	};
	return { load, replace };
}

it('shows each replaced file on the next page load', async () => {
	const { load, replace } = await serveSite();
	expect((await load()).text).toBe('old words');
	replace('new words');
	expect((await load()).text).toBe('new words');
	replace('newest words');
	expect((await load()).text).toBe('newest words');
});

it('keeps the loaded modules while no file changes', async () => {
	const { load } = await serveSite();
	await load();
	await new Promise((resolve) => setTimeout(resolve, 100));
	const { evaluation } = await load();
	expect((await load()).evaluation).toBe(evaluation);
});
