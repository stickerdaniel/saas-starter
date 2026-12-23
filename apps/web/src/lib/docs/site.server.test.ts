import { afterEach, describe, expect, it, vi } from 'vitest';

function loadWithMissingPage(building: boolean) {
	vi.resetModules();
	vi.doMock('$app/env', () => ({ building }));
	vi.doMock('./catalog', () => ({
		docsCatalog: { pages: [{ source: 'docs/guide.md', slug: '', section: 'Guide' }] }
	}));
	vi.doMock('./source.server', () => ({
		repositoryDocs: { root: 'docs/', markdown: {}, assets: {} }
	}));
	return import('./site.server');
}

afterEach(() => {
	vi.doUnmock('$app/env');
	vi.doUnmock('./catalog');
	vi.doUnmock('./source.server');
	vi.doUnmock('./engine');
});

describe('publishedDocs', () => {
	it('leaves a broken catalog to the first request at runtime, outside Worker startup', async () => {
		const { publishedDocs } = await loadWithMissingPage(false);
		expect(publishedDocs).toThrow(/^Docs page docs\/guide\.md: the file does not exist$/);
	});

	it('fails the build that loads a broken catalog', async () => {
		await expect(loadWithMissingPage(true)).rejects.toThrow(
			/^Docs page docs\/guide\.md: the file does not exist$/
		);
	});

	it('publishes an empty catalog once', async () => {
		const publishDocs = vi.fn(() => null);
		vi.resetModules();
		vi.doMock('$app/env', () => ({ building: false }));
		vi.doMock('./engine', () => ({ publishDocs }));
		const { publishedDocs } = await import('./site.server');
		expect([publishedDocs(), publishedDocs()]).toEqual([null, null]);
		expect(publishDocs).toHaveBeenCalledTimes(1);
	});
});
