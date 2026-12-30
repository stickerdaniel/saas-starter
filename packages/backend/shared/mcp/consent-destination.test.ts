import { describe, expect, it } from 'vitest';
import { consentDestination } from './consent-destination';

const destinationOf = (redirectUri: string) =>
	consentDestination(new URLSearchParams({ redirect_uri: redirectUri }));

describe('consentDestination', () => {
	it('names the host of a hosted redirect URI', () => {
		expect(destinationOf('https://claude.ai/api/mcp/auth_callback')).toEqual({
			kind: 'hosted',
			host: 'claude.ai'
		});
		expect(destinationOf('https://app.example.com:8443/callback')).toEqual({
			kind: 'hosted',
			host: 'app.example.com:8443'
		});
		expect(destinationOf('https://bücher.example/callback')).toEqual({
			kind: 'hosted',
			host: 'xn--bcher-kva.example'
		});
	});

	it.each([
		'http://127.0.0.1:43111/callback',
		'http://127.8.9.10/callback',
		'http://[::1]:43111/callback',
		'http://localhost:3000/callback',
		'claude://claude.ai/mcp-auth-callback/sdk',
		'cursor://anysphere.cursor-mcp/oauth/callback',
		'CURSOR://anysphere.cursor-mcp/oauth/callback',
		'vscode://publisher.extension/callback',
		'vscode-insiders://publisher.extension/callback',
		'vscodium://publisher.extension/callback',
		'warp://mcp/oauth2callback',
		'warppreview://mcp/oauth2callback',
		'com.example.app:/oauth2redirect',
		'com.example-company.app2:///oauth/callback'
	])('names an app on this device for %s', (redirectUri) => {
		expect(destinationOf(redirectUri).kind).toBe('device');
	});

	it('names the host of a name that only looks like loopback', () => {
		for (const host of ['localhost.example', '127.0.0.1.example']) {
			expect(destinationOf(`https://${host}/callback`), host).toEqual({ kind: 'hosted', host });
		}
	});

	it('knows no destination without a parsable redirect URI', () => {
		expect(consentDestination(new URLSearchParams({ client_id: 'client' }))).toEqual({
			kind: 'unknown'
		});
		expect(destinationOf('not a url')).toEqual({ kind: 'unknown' });
	});

	it.each([
		'unlisted://oauth/callback',
		'cursor-other://oauth/callback',
		'my-cursor://oauth/callback',
		'com.:/oauth/callback',
		'com.example.app://callback.example/oauth',
		'com.example.app:/.//callback.example/oauth',
		'com.example.app:callback',
		'web+com.example.app:/oauth/callback',
		'googlechromes://callback.example/oauth',
		'mailto:someone@callback.example'
	])('knows no destination for %s', (redirectUri) => {
		expect(destinationOf(redirectUri)).toEqual({ kind: 'unknown' });
	});
});
