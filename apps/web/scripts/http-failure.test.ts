import { describe, expect, it, vi } from 'vitest';
import { fetchJson } from './e2e-ci';
import { httpFailure } from './http-failure';

const HOST = '17c282b0-saas-starter.daniel-ce4.workers.dev';
const WORKER_THREW = `<!DOCTYPE html>
<html class="no-js" lang="en-US">
<head>
	<title>Worker threw exception | ${HOST} | Cloudflare</title>
	<meta charset="UTF-8">
</head>
<body>
	<div id="cf-wrapper">
		<div id="cf-error-details" class="cf-error-details-wrapper">
			<div class="cf-wrapper cf-header cf-error-overview">
				<h1>
					<span class="cf-error-type" data-translate="error">Error</span>
					<span class="cf-error-code">1101</span>
					<small class="heading-ray-id">Ray ID: a66e0874da03f7dd &bull; 2026-12-08 19:04:50 UTC</small>
				</h1>
				<h2 class="cf-subheadline" data-translate="error_desc">Worker threw exception</h2>
			</div>
			<div class="cf-error-footer cf-wrapper">
				<p class="text-13">
					<span class="cf-footer-item sm:block sm:mb-1">Cloudflare Ray ID: <strong class="font-semibold">a66e0874da03f7dd</strong></span>
				</p>
			</div>
		</div>
	</div>
</body>
</html>`;

const html = (headers: HeadersInit = {}) =>
	new Response(WORKER_THREW, {
		status: 500,
		headers: { 'content-type': 'text/html; charset=UTF-8', ...headers }
	});

describe('httpFailure', () => {
	it('names the code, title and Ray ID of a Cloudflare 1101 page', async () => {
		await expect(httpFailure(html({ 'cf-ray': 'a66e0874da03f7dd-LAX' }))).resolves.toBe(
			`HTTP 500 cloudflare-error=1101 title="Worker threw exception | ${HOST} | Cloudflare" cf-ray=a66e0874da03f7dd-LAX`
		);
	});

	it('takes the Ray ID from the page when the header is missing', async () => {
		await expect(httpFailure(html())).resolves.toMatch(/ cf-ray=a66e0874da03f7dd$/);
	});

	it('reads the plain-text error body Cloudflare sends to non-browser clients', async () => {
		const response = new Response('error code: 1101', {
			status: 500,
			headers: { 'cf-ray': 'a66e0874da03f7dd-LAX' }
		});
		await expect(httpFailure(response)).resolves.toBe(
			'HTTP 500 cloudflare-error=1101 title=- cf-ray=a66e0874da03f7dd-LAX'
		);
	});

	it('keeps a hostile title from forming a workflow command', async () => {
		const response = new Response('<title>x ##[error]y ::warning::z</title>', { status: 502 });
		const line = await httpFailure(response);
		expect(line).toBe('HTTP 502 cloudflare-error=- title="x ???error?y ::warning::z" cf-ray=-');
	});

	it('gives up on a body that stalls and keeps the status and Ray ID', async () => {
		vi.useFakeTimers();
		try {
			const stalled = new Response(new ReadableStream(), {
				status: 500,
				headers: { 'cf-ray': 'a66e0874da03f7dd-LAX' }
			});
			const line = httpFailure(stalled);
			await vi.advanceTimersByTimeAsync(1_000);
			await expect(line).resolves.toBe(
				'HTTP 500 cloudflare-error=- title=- cf-ray=a66e0874da03f7dd-LAX'
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('fails a preview metadata read with the summary', async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockImplementation(async () => html({ 'cf-ray': 'a66e0874da03f7dd-LAX' }));
		await expect(
			fetchJson(`https://${HOST}/_app/version.json`, {}, 1_000, fetcher)
		).rejects.toThrow(
			`HTTP 500 cloudflare-error=1101 title="Worker threw exception | ${HOST} | Cloudflare" cf-ray=a66e0874da03f7dd-LAX`
		);
	});
});
