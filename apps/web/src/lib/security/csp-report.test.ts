// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { forwardCspReport } from './csp-report';

const DSN = 'https://publickey@ingest.example/7';
const TOKEN = 'share-token-sentinel-3b1f';

function reportRequest(body: string): Request {
	return new Request('https://example.com/api/csp-report', {
		method: 'POST',
		headers: {
			'content-type': 'application/csp-report',
			'content-length': String(Buffer.byteLength(body)),
			'user-agent': 'csp-test',
			cookie: `session=${TOKEN}`,
			referer: `https://example.com/en/share/${TOKEN}`
		},
		body
	});
}

const browserReport = (fields: Record<string, unknown> = {}) =>
	JSON.stringify({
		'csp-report': {
			'document-uri': `https://example.com/en/share/${TOKEN}?token=${TOKEN}`,
			referrer: `https://example.com/en/signin?redirectTo=%2Fen%2Fshare%2F${TOKEN}`,
			'violated-directive': 'script-src-elem',
			'effective-directive': 'script-src-elem',
			'original-policy': "script-src 'self'; report-uri /api/csp-report",
			disposition: 'report',
			'blocked-uri': `https://widgets.example/loader.js?page=${TOKEN}`,
			'source-file': `https://example.com/en/share/${TOKEN}`,
			'script-sample': TOKEN,
			'line-number': 12,
			'status-code': 200,
			...fields
		}
	});

describe('forwardCspReport', () => {
	it('sends Sentry the directive and the origins, and no page address', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok'));

		const response = await forwardCspReport(reportRequest(browserReport()), { dsn: DSN, fetch });

		expect(response.status).toBe(204);
		expect(fetch).toHaveBeenCalledOnce();
		const [url, init] = fetch.mock.calls[0]!;
		expect(url).toBe('https://ingest.example/api/7/security/?sentry_key=publickey');
		expect(JSON.stringify(init)).not.toContain(TOKEN);
		expect(JSON.parse(String(init?.body))).toEqual({
			'csp-report': {
				'document-uri': 'https://example.com',
				'effective-directive': 'script-src-elem',
				'violated-directive': 'script-src-elem',
				'blocked-uri': 'https://widgets.example',
				'source-file': 'https://example.com',
				disposition: 'report'
			}
		});
	});

	it.each(['inline', 'eval', 'chrome-extension'])(
		'keeps the blocked keyword %s',
		async (blocked) => {
			const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok'));
			await forwardCspReport(reportRequest(browserReport({ 'blocked-uri': blocked })), {
				dsn: DSN,
				fetch
			});
			expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))['csp-report']['blocked-uri']).toBe(
				blocked
			);
		}
	);

	it.each([
		'http://127.0.0.1:4871/en',
		'https://example.com.proxy.example/en',
		'https://preview.example.com/en',
		'about',
		undefined
	])('sends nothing for a report of the page %s', async (page) => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		await forwardCspReport(reportRequest(browserReport({ 'document-uri': page })), {
			dsn: DSN,
			fetch
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		['text that is no JSON', `token=${TOKEN}`, 400],
		['JSON that is no report', JSON.stringify([TOKEN]), 400],
		[
			'a directive no policy has',
			browserReport({ 'effective-directive': TOKEN, 'violated-directive': TOKEN }),
			400
		],
		['a report over the size limit', browserReport({ referrer: 'x'.repeat(16 * 1024) }), 413]
	])('refuses %s and sends nothing', async (_label, body, status) => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		expect((await forwardCspReport(reportRequest(body), { dsn: DSN, fetch })).status).toBe(status);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('answers the browser when Sentry is unreachable', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => {
			throw new TypeError('fetch failed');
		});
		const response = await forwardCspReport(reportRequest(browserReport()), { dsn: DSN, fetch });
		expect(response.status).toBe(204);
	});
});
