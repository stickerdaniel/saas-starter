import { describe, expect, it } from 'vitest';
import { resolveDeploymentSiteOrigin } from './origin';

describe('resolveDeploymentSiteOrigin', () => {
	it('ignores inherited production origins for a preview', () => {
		expect(
			resolveDeploymentSiteOrigin(
				{ isPreview: true, siteUrl: 'https://preview.example.com' },
				{ PUBLIC_SITE_URL: 'not a url', SITE_URL: 'https://production.example.com' }
			)
		).toBe('https://preview.example.com');
	});
});
