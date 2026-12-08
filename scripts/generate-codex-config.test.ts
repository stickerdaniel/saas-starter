import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CODEX_CONFIG, MCP_JSON, renderCodexConfig } from './generate-codex-config';

describe('Codex MCP config', () => {
	it('matches the servers in .mcp.json', () => {
		expect(
			readFileSync(CODEX_CONFIG, 'utf8') === renderCodexConfig(readFileSync(MCP_JSON, 'utf8')),
			'Run `bun run generate:codex-config` and commit .codex/config.toml'
		).toBe(true);
	});

	it('rejects a server field it cannot carry over', () => {
		const withEnv = JSON.stringify({
			mcpServers: { tool: { type: 'stdio', command: 'bunx', env: { TOKEN: '${TOKEN}' } } }
		});
		expect(() => renderCodexConfig(withEnv)).toThrow('has env');
	});

	it('rejects a variable reference that Codex would pass through literally', () => {
		const withVariable = JSON.stringify({
			mcpServers: { tool: { type: 'stdio', command: 'bunx', args: ['--config', '${CONFIG:-a}'] } }
		});
		expect(() => renderCodexConfig(withVariable)).toThrow('without expanding it');
	});
});
