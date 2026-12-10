import { describe, expect, it } from 'vitest';
import { emptyCatalog, publishedCatalog } from './__fixtures__/catalogs';
import { gettingStartedPathOf } from './publication';
import { STARTER_PAGES } from './starter-pages';

describe('the Getting started link target', () => {
	it('is the Getting started page when the catalog publishes it', () => {
		expect(gettingStartedPathOf({ pages: STARTER_PAGES })).toBe('/docs/getting-started');
	});

	it('is absent when the catalog publishes no Getting started page', () => {
		expect(gettingStartedPathOf(publishedCatalog)).toBeUndefined();
		expect(gettingStartedPathOf(emptyCatalog)).toBeUndefined();
	});
});
