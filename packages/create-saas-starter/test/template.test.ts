import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEMPLATE_SHA } from '../src/options.js';
import { downloadTemplateArchive, resolveTemplateRef, type FetchLike } from '../src/template.js';

const signal = () => new AbortController().signal;
const reply =
	(status: number, headers: Record<string, string> = {}): FetchLike =>
	async () =>
		new Response('{}', { status, headers });

describe('template HTTP client', () => {
	it('uses the pinned SHA without a ref-resolution request', async () => {
		const fetcher = vi.fn<FetchLike>();
		await expect(resolveTemplateRef(undefined, signal(), fetcher)).resolves.toEqual({
			ref: DEFAULT_TEMPLATE_SHA,
			sha: DEFAULT_TEMPLATE_SHA
		});
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('resolves one user ref through the credential-free GitHub API', async () => {
		const sha = 'a'.repeat(40);
		const fetcher = vi.fn<FetchLike>(async (input, init) => {
			const url = new URL(String(input));
			const headers = new Headers(init?.headers);
			expect(url.href).toBe(
				'https://api.github.com/repos/stickerdaniel/saas-starter/commits/release%2Fv1'
			);
			expect(init?.redirect).toBe('manual');
			expect(headers.has('authorization')).toBe(false);
			return Response.json({ sha });
		});

		await expect(resolveTemplateRef('release/v1', signal(), fetcher)).resolves.toEqual({
			ref: 'release/v1',
			sha
		});
		expect(fetcher).toHaveBeenCalledOnce();
	});

	it('downloads only a full SHA from codeload', async () => {
		const sha = 'b'.repeat(40);
		const fetcher = vi.fn<FetchLike>(async (input, init) => {
			expect(String(input)).toBe(
				`https://codeload.github.com/stickerdaniel/saas-starter/tar.gz/${sha}`
			);
			expect(new Headers(init?.headers).has('authorization')).toBe(false);
			return new Response(Buffer.from('archive'));
		});
		await expect(downloadTemplateArchive(sha, signal(), fetcher)).resolves.toEqual(
			Buffer.from('archive')
		);
		await expect(downloadTemplateArchive('main', signal(), fetcher)).rejects.toThrow(
			'full commit SHA'
		);
	});

	it('rejects redirect hosts, redirect loops, HTTP failures, and malformed metadata', async () => {
		await expect(
			resolveTemplateRef(
				'main',
				signal(),
				async () =>
					new Response(null, {
						status: 302,
						headers: { location: 'https://example.com/steal' }
					})
			)
		).rejects.toThrow('unexpected host');
		await expect(
			resolveTemplateRef(
				'main',
				signal(),
				async () => new Response(null, { status: 302, headers: { location: '/again' } })
			)
		).rejects.toThrow('redirect limit');
		await expect(
			resolveTemplateRef('main', signal(), async () => new Response('no', { status: 503 }))
		).rejects.toThrow('HTTP 503');
		await expect(
			resolveTemplateRef('main', signal(), async () => Response.json({ sha: 'short' }))
		).rejects.toThrow('full commit SHA');
	});

	it('names an exhausted GitHub API rate limit and its reset time', async () => {
		const limited = (status: number, reset?: string) =>
			resolveTemplateRef(
				'main',
				signal(),
				reply(status, {
					'x-ratelimit-remaining': '0',
					...(reset === undefined ? {} : { 'x-ratelimit-reset': reset })
				})
			);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
		try {
			for (const status of [403, 429]) {
				await expect(limited(status, '1800000000')).rejects.toThrow(
					new RegExp(
						`HTTP ${status}\\b.*limit for unauthenticated API requests.*used up.*2027-01-15T08:00:00\\.000Z`
					)
				);
			}
			for (const reset of ['1700000000', '0', 'soon', undefined]) {
				await expect(limited(403, reset)).rejects.toThrow(
					/HTTP 403\b.*limit for unauthenticated API requests.*used up\. Try again later\.$/
				);
			}
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the generic HTTP failure for other responses and archive downloads', async () => {
		const sha = 'c'.repeat(40);
		const limited = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' };
		const cases: Array<[() => Promise<unknown>, number]> = [
			[() => resolveTemplateRef('main', signal(), reply(403)), 403],
			[() => resolveTemplateRef('main', signal(), reply(429)), 429],
			[
				() => resolveTemplateRef('main', signal(), reply(403, { 'x-ratelimit-remaining': '1' })),
				403
			],
			[
				() => resolveTemplateRef('main', signal(), reply(503, { 'x-ratelimit-remaining': '0' })),
				503
			],
			[() => downloadTemplateArchive(sha, signal(), reply(403, limited)), 403],
			[() => downloadTemplateArchive(sha, signal(), reply(429, limited)), 429]
		];
		for (const [request, status] of cases) {
			await expect(request()).rejects.toThrow(
				new RegExp(`^Template request failed with HTTP ${status}\\.$`)
			);
		}
	});

	it('stops oversized responses and honors abort signals', async () => {
		await expect(
			resolveTemplateRef('main', signal(), async () => new Response(Buffer.alloc(1024 * 1024 + 1)))
		).rejects.toThrow('exceeded');
		const controller = new AbortController();
		controller.abort(new Error('test abort'));
		const fetcher: FetchLike = async (_input, init) => {
			if (init?.signal?.aborted) throw init.signal.reason;
			return Response.json({ sha: 'a'.repeat(40) });
		};
		await expect(resolveTemplateRef('main', controller.signal, fetcher)).rejects.toThrow(
			'test abort'
		);
	});
});
