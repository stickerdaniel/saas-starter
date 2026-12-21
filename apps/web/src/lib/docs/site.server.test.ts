import { afterEach, describe, expect, it, vi } from 'vitest';

function loadWithMissingPages(building: boolean) {
	vi.resetModules();
	vi.doMock('$app/env', () => ({ building }));
	vi.doMock('./source.server', () => ({
		repositoryDocs: { root: 'docs/', markdown: {}, assets: {} }
	}));
	return import('./site.server');
}

afterEach(() => {
	vi.doUnmock('$app/env');
	vi.doUnmock('./source.server');
});

describe('publishedDocs', () => {
	it('leaves a broken catalog to the first request at runtime, outside Worker startup', async () => {
		const { publishedDocs } = await loadWithMissingPages(false);
		expect(publishedDocs).toThrow(/^Docs page docs\/introduction\.md: the file does not exist$/);
	});

	it('fails the build that loads a broken catalog', async () => {
		await expect(loadWithMissingPages(true)).rejects.toThrow(
			/^Docs page docs\/introduction\.md: the file does not exist$/
		);
	});
});
