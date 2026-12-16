import { describe, expect, it } from 'vitest';
import { NOT_FOUND_PATH, reportedPath } from './routes';

describe('reportedPath', () => {
	it('keeps known routes with and without a locale', () => {
		expect(reportedPath('/')).toBe('/');
		expect(reportedPath('/en')).toBe('/en');
		expect(reportedPath('/de/pricing')).toBe('/de/pricing');
		expect(reportedPath('/fr/app/settings/')).toBe('/fr/app/settings');
		expect(reportedPath('/app/ai-chat')).toBe('/app/ai-chat');
	});

	it('reports a rest route by its template for any number of further segments', () => {
		expect(reportedPath('/en/docs')).toBe('/en/docs/[...slug]');
		expect(reportedPath('/de/docs/reference/code')).toBe('/de/docs/[...slug]');
		expect(reportedPath('/en/docs/anything')).toBe('/en/docs/[...slug]');
		expect(reportedPath('/en/docsx')).toBe(NOT_FOUND_PATH);
	});

	it('reports an invitation link by its template and never the invitation id', () => {
		expect(reportedPath('/en/accept-invitation/x')).toBe('/en/accept-invitation/[id]');
		expect(reportedPath('/de/accept-invitation/k57abc123')).toBe('/de/accept-invitation/[id]');
	});

	it('reports everything else as the 404 path', () => {
		for (const path of [
			'/en/jane-doe',
			'/en/private-medical-note',
			'/it/pricing',
			'/en/pricing/extra',
			'/en/app/%40me'
		]) {
			expect(reportedPath(path)).toBe(NOT_FOUND_PATH);
		}
	});
});
