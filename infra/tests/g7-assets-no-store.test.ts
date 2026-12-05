import { generateWorkerShim } from '@alchemy.run/frontend-frameworks/sveltekit/cloudflare';
import { describe, expect, it } from 'bun:test';

const dataModule = (source: string) =>
	`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

const fetchShim = async (
	pathname: string,
	notFoundHandling?: 'single-page-application'
): Promise<Response> => {
	Object.assign(globalThis, {
		caches: { default: { match: async () => undefined, put: async () => {} } }
	});
	const source = generateWorkerShim({
		serverImport: dataModule(
			`export const server = { init: async () => {}, respond: async () => new Response("kit", { status: 404 }) };`
		),
		manifestImport: dataModule(
			`export const assets = new Set(); export const app_path = "_app"; export const prerendered = new Set(); export const base_path = ""; export const routes = [];`
		),
		assetsBinding: 'ASSETS',
		notFoundHandling
	}).replace("'cloudflare:workers'", JSON.stringify(dataModule('export const env = {};')));
	const worker = (await import(dataModule(source))) as {
		default: { fetch(req: Request, env: unknown, ctx: unknown): Promise<Response> };
	};
	const ASSETS = {
		fetch: async () =>
			new Response('missing', {
				status: 404,
				headers: { 'cache-control': 'public, max-age=31536000, immutable' }
			})
	};
	return worker.default.fetch(
		new Request(`https://app.example${pathname}`, { headers: { accept: 'text/html' } }),
		{ ASSETS },
		{ waitUntil: () => {} }
	);
};

describe('G7 generateWorkerShim assets error responses', () => {
	it('returns an immutable asset 404 with cache-control: no-store', async () => {
		const res = await fetchShim('/_app/immutable/missing.js');
		expect(res.status).toBe(404);
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it('returns a deferred SPA miss with cache-control: no-store', async () => {
		const res = await fetchShim('/nowhere', 'single-page-application');
		expect(res.status).toBe(404);
		expect(res.headers.get('cache-control')).toBe('no-store');
	});
});
