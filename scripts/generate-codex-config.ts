import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
export const MCP_JSON = path.join(ROOT, '.mcp.json');
export const CODEX_CONFIG = path.join(ROOT, '.codex/config.toml');

const FIELDS = {
	stdio: ['type', 'command', 'args'],
	http: ['type', 'url']
} as const;

type Transport = keyof typeof FIELDS;

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isTransport = (value: unknown): value is Transport =>
	typeof value === 'string' && Object.hasOwn(FIELDS, value);

const tomlKey = (key: string) => (BARE_KEY.test(key) ? key : JSON.stringify(key));

function serverTable(name: string, server: unknown): string {
	const fail = (reason: string) => {
		throw new Error(`.mcp.json server "${name}" ${reason}`);
	};
	const literal = (value: string) =>
		value.includes('${')
			? fail(`has ${value}; Codex passes \${...} through without expanding it`)
			: JSON.stringify(value);
	if (!isRecord(server)) return fail('is not an object');
	const { type } = server;
	if (!isTransport(type)) return fail(`has type ${JSON.stringify(type)}; use "stdio" or "http"`);
	const allowed: readonly string[] = FIELDS[type];
	const unmapped = Object.keys(server).filter((key) => !allowed.includes(key));
	if (unmapped.length > 0) {
		return fail(`has ${unmapped.join(', ')}, which the Codex config generator does not map`);
	}
	const lines = [`[mcp_servers.${tomlKey(name)}]`];
	if (type === 'http') {
		if (typeof server.url !== 'string') return fail('needs a string url');
		lines.push(`url = ${literal(server.url)}`);
	} else {
		const { command, args = [] } = server;
		if (typeof command !== 'string') return fail('needs a string command');
		if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
			return fail('needs args as an array of strings');
		}
		lines.push(`command = ${literal(command)}`);
		if (args.length > 0) lines.push(`args = [${args.map(literal).join(', ')}]`);
	}
	return lines.join('\n');
}

export function renderCodexConfig(mcpJson: string): string {
	const parsed: unknown = JSON.parse(mcpJson);
	if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
		throw new Error('.mcp.json needs an mcpServers object');
	}
	const tables = Object.entries(parsed.mcpServers).map(([name, server]) =>
		serverTable(name, server)
	);
	return (
		[
			'# Generated from .mcp.json by `bun run generate:codex-config`. Edit .mcp.json instead.',
			...tables
		].join('\n\n') + '\n'
	);
}

if (import.meta.main) {
	writeFileSync(CODEX_CONFIG, renderCodexConfig(readFileSync(MCP_JSON, 'utf8')));
	console.log('Generated .codex/config.toml from .mcp.json');
}
