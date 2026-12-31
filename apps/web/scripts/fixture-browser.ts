import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	chromium,
	expect as playwrightExpect,
	type Browser,
	type Page,
	type Request
} from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

const root = fileURLToPath(new URL('../', import.meta.url));
export const operationTimeout = 60_000;
export const shutdownTimeout = 10_000;
const checkTimeout = 300_000;

export const expect = playwrightExpect.configure({ timeout: operationTimeout });

async function deadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}

function failStalledLoads(page: Page, fail: (error: Error) => void) {
	const pending = new Set<Request>();
	let loading = false;
	let stalled: ReturnType<typeof setTimeout> | undefined;
	const restart = () => {
		clearTimeout(stalled);
		if (!loading) return;
		stalled = setTimeout(() => {
			const urls = Array.from(pending, (request) => request.url());
			fail(
				new Error(
					`Page load stalled: no request finished for ${operationTimeout}ms while waiting for ${urls.slice(0, 5).join(', ') || 'the fixture script to finish'}`
				)
			);
		}, operationTimeout);
	};
	const settle = (request: Request) => {
		pending.delete(request);
		restart();
	};
	const stop = () => {
		loading = false;
		restart();
	};
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
			pending.clear();
			loading = true;
		}
		pending.add(request);
		restart();
	});
	page.on('requestfinished', settle);
	page.on('requestfailed', settle);
	page.on('load', stop);
	page.on('close', stop);
}

/**
 * Mounts one Svelte fixture with the application stylesheet from an owned Vite server and
 * hands its page in headless Chromium to `run`, for layout checks that need a real CSS
 * engine but no backend. Query parameters on `origin` reach the fixture as string props.
 */
export async function runFixtureCheck({
	label,
	fixture,
	run
}: {
	/** Names the check in deadline errors and the timing line. */
	label: string;
	/** Fixture component path relative to the repository root. */
	fixture: string;
	run: (page: Page, origin: string) => Promise<void>;
}) {
	const started = performance.now();
	const temporary = await mkdtemp(join(tmpdir(), 'fixture-browser-'));
	let server: ViteDevServer | undefined;
	let browser: Browser | undefined;
	let stopping = false;
	let workFinished = false;
	let passed = false;
	try {
		await deadline(
			(async () => {
				const tsconfig = join(temporary, 'tsconfig.json');
				await writeFile(
					tsconfig,
					JSON.stringify({
						compilerOptions: {
							target: 'ESNext',
							module: 'ESNext',
							moduleResolution: 'Bundler',
							verbatimModuleSyntax: true
						}
					})
				);
				server = await createServer({
					configFile: false,
					root,
					publicDir: false,
					tsconfig,
					cacheDir: join(temporary, 'vite'),
					optimizeDeps: { noDiscovery: true, entries: [] },
					plugins: [
						svelte({
							configFile: false,
							prebundleSvelteLibraries: false,
							preprocess: vitePreprocess()
						}),
						tailwindcss(),
						{
							name: 'fixture-browser',
							configResolved(config) {
								for (const environment of Object.values(config.environments)) {
									environment.optimizeDeps.noDiscovery = true;
									environment.optimizeDeps.include = [];
								}
								config.optimizeDeps.include = [];
							},
							resolveId(id) {
								if (id === '$app/env') return '\0fixture-browser-env';
							},
							load(id) {
								if (id === '\0fixture-browser-env') return 'export const browser = true;';
							},
							configureServer(vite) {
								vite.middlewares.use((request, response, next) => {
									if (new URL(request.url ?? '/', 'http://fixture').pathname !== '/') return next();
									response.setHeader('Content-Type', 'text/html');
									response.end(
										`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${label}</title></head><body><div id="app"></div><script type="module" onerror="reportError(new Error('The fixture script failed to load'))">import {mount} from '/node_modules/svelte/src/index-client.js';import App from '/${fixture}';import '/scripts/fixture-browser.css';mount(App,{target:document.getElementById('app'),props:Object.fromEntries(new URLSearchParams(location.search))});</script></body></html>`
									);
								});
							}
						}
					],
					server: { host: '127.0.0.1', port: 0, strictPort: true }
				});
				if (stopping) {
					await server.close();
					return;
				}
				await deadline(server.listen(), operationTimeout, 'Vite startup');
				if (stopping) return;
				const address = server.httpServer?.address();
				assert(
					address && typeof address !== 'string',
					'The owned Vite server must bind a free loopback port'
				);
				browser = await chromium.launch({ headless: true, timeout: operationTimeout });
				if (stopping) {
					await browser.close();
					return;
				}
				const page = await deadline(
					browser.newPage({
						viewport: { width: 1280, height: 800 },
						reducedMotion: 'reduce'
					}),
					operationTimeout,
					'Opening the browser page'
				);
				page.setDefaultTimeout(operationTimeout);
				page.setDefaultNavigationTimeout(0);
				const broken = Promise.withResolvers<never>();
				const failedRequests: string[] = [];
				page.on('response', (response) => {
					if (response.status() >= 400)
						failedRequests.push(`${response.url()} (${response.status()})`);
				});
				page.on('requestfailed', (request) =>
					failedRequests.push(`${request.url()} (${request.failure()?.errorText})`)
				);
				page.on('pageerror', (error) =>
					broken.reject(
						new Error(
							[
								`The real fixture must not raise browser errors: ${error.message}`,
								...failedRequests
							].join('\n'),
							{ cause: error }
						)
					)
				);
				failStalledLoads(page, broken.reject);
				const origin = `http://127.0.0.1:${address.port}`;
				// Chromium drops its open connections, loopback included, whenever a network
				// interface of the host changes, so Playwright fetches from Vite in its place.
				await page.route(`${origin}/**`, async (route) => {
					try {
						await route.fulfill({ response: await route.fetch({ timeout: 0, maxRetries: 3 }) });
					} catch (error) {
						broken.reject(error);
					}
				});
				await Promise.race([run(page, origin), broken.promise]);
			})().finally(() => {
				workFinished = true;
			}),
			checkTimeout,
			label
		);
		passed = true;
	} finally {
		stopping = true;
		// Last resort for a stuck third-party shutdown, after both closes have been attempted.
		const hardDeadline = setTimeout(() => {
			console.error(`${label} exceeded its overall shutdown deadline`);
			process.exit(1);
		}, 3 * shutdownTimeout);
		const cleanup = await Promise.allSettled([
			deadline(
				Promise.resolve().then(() => browser?.close()),
				shutdownTimeout,
				'Browser shutdown'
			),
			deadline(
				Promise.resolve().then(() => server?.close()),
				shutdownTimeout,
				'Vite shutdown'
			)
		]);
		await rm(temporary, { recursive: true, force: true });
		console.log(`${label}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
		const stuck = cleanup.filter((result) => result.status === 'rejected');
		for (const result of stuck)
			console.warn(`Warning: ${label} teardown: ${String(result.reason)}`);
		if (stuck.length === 0) {
			if (workFinished) clearTimeout(hardDeadline);
		} else if (passed) process.exit();
	}
}
