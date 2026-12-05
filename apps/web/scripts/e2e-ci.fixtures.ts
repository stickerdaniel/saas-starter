import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import type { PreviewCheck } from './e2e-ci';

export const sha = 'a'.repeat(40);
export const uuid = (digit: string) =>
	`${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
export const current = uuid('c');
export const old = uuid('b');
export const alias = 'https://branch-starter.example.workers.dev';
export const backends = {
	convexUrl: 'https://current-lark.convex.cloud',
	convexSiteUrl: 'https://current-lark.convex.site'
};

export type Handler = (request: IncomingMessage, response: ServerResponse) => void;
const servers: Array<{ close(): void; closeAllConnections(): void }> = [];

export function closeServers() {
	for (const server of servers.splice(0)) {
		server.closeAllConnections();
		server.close();
	}
}

export async function serve(handler: Handler): Promise<{ origin: string; paths: string[] }> {
	const paths: string[] = [];
	const server = createServer((request, response) => {
		paths.push(request.url!);
		handler(request, response);
	});
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths };
}

export function json(response: ServerResponse, body: unknown, status = 200) {
	response.writeHead(status, { 'content-type': 'application/json' });
	response.end(JSON.stringify(body));
}

const root = resolve(import.meta.dirname, '..');
export function runCli(
	args: string[],
	env: Record<string, string>,
	bunArgs: string[] = [],
	signal?: AbortSignal
) {
	const inherited = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR'];
	return new Promise<{ code: number | null; output: string }>((done) => {
		const child = spawn('bun', ['--no-env-file', ...bunArgs, 'scripts/e2e-ci.ts', ...args], {
			cwd: root,
			signal,
			env: {
				...Object.fromEntries(
					inherited.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : []))
				),
				...env
			}
		});
		let output = '';
		child.stdout.on('data', (chunk) => (output += chunk));
		child.stderr.on('data', (chunk) => (output += chunk));
		child.on('error', () => {});
		child.on('close', (code) => done({ code, output }));
	});
}

// Summary lines follow the actual Workers Builds check-run output.
export function check(
	overrides: Partial<PreviewCheck> & { build?: string; version?: string } = {}
) {
	const { build = current, version = '7f285582', ...record } = overrides;
	return {
		id: 2,
		head_sha: sha,
		status: 'completed',
		conclusion: 'success',
		completed_at: '2026-10-02T14:56:23Z',
		app: { slug: 'cloudflare-workers-and-pages' },
		output: {
			summary: `\nBuild ID: [${build}](https://dash.cloudflare.com/account/workers/services/view/starter/production/builds/${build})\nScript: [starter](https://dash.cloudflare.com/account/workers/services/view/starter/production)\nVersion ID: ${version}-0000\nPreview URL: https://${version}-starter.example.workers.dev\nPreview Alias URL: ${alias}\n`
		},
		...record
	} satisfies PreviewCheck;
}
