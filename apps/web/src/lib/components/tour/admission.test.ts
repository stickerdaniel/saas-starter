import { describe, expect, it } from 'vitest';
import { resolveAnalyticsConfig } from '#lib/analytics/config.js';
import { consentSignal } from './admission';

const configured = resolveAnalyticsConfig(
	{ apiKey: 'phc_test', apiHost: 'https://eu.i.posthog.com', allowedHosts: 'app.test' },
	'app.test'
);

describe('consent signal for the tour', () => {
	it('treats disabled analytics as settled, an invalid host included', () => {
		const invalidHost = resolveAnalyticsConfig(
			{ apiKey: 'phc_test', apiHost: 'not a host', allowedHosts: 'app.test' },
			'app.test'
		);
		expect(invalidHost).toMatchObject({ enabled: false, reason: 'invalid_host' });
		expect(consentSignal(invalidHost, { status: 'pending', bannerOpen: false })).toBe('settled');
	});

	it('settles on a granted or denied choice with the banner closed', () => {
		expect(configured.enabled).toBe(true);
		expect(consentSignal(configured, { status: 'denied', bannerOpen: false })).toBe('settled');
		expect(consentSignal(configured, { status: 'granted', bannerOpen: false })).toBe('settled');
	});

	it('waits for an unread choice and skips behind an open banner', () => {
		expect(consentSignal(configured, { status: 'pending', bannerOpen: false })).toBe('pending');
		expect(consentSignal(configured, { status: 'pending', bannerOpen: true })).toBe('banner');
		expect(consentSignal(configured, { status: 'denied', bannerOpen: true })).toBe('banner');
	});
});
