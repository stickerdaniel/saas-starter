import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';

export const MCP_SERVER = {
	name: LEGAL_CONFIG.brandName.toLowerCase().replaceAll(/[^a-z0-9._-]+/g, '-'),
	version: '1.0.0',
	protocolVersion: '2026-07-28'
} as const;

export const MCP_SERVER_CARD_PATH = '/.well-known/mcp/server-card.json';
