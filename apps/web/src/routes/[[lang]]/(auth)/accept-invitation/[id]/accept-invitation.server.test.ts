// @vitest-environment node
import { isHttpError, isRedirect, type ServerLoadEvent } from '@sveltejs/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({ collaboration: true }));
vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: config
}));

const { load } = await import('./+page.server');

const event = (lang: string, token?: string) =>
	({
		locals: { token },
		params: { lang, id: 'inv_1' },
		url: new URL(`https://example.com/${lang}/accept-invitation/inv_1`)
	}) as unknown as Parameters<typeof load>[0] & ServerLoadEvent;

const outcome = (run: () => unknown) => {
	try {
		return { value: run() };
	} catch (thrown) {
		if (isHttpError(thrown)) return { status: thrown.status };
		if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
		throw thrown;
	}
};

afterEach(() => {
	config.collaboration = true;
});

describe('the accept-invitation load', () => {
	it('answers 404 while collaboration is off, before any sign-in redirect', () => {
		config.collaboration = false;
		expect(outcome(() => load(event('en')))).toEqual({ status: 404 });
		expect(outcome(() => load(event('en', 'token')))).toEqual({ status: 404 });
	});

	it('sends a signed-out visitor to the localized sign-in with this page as the return', () => {
		expect(outcome(() => load(event('de')))).toEqual({
			status: 303,
			location: '/de/signin?redirectTo=%2Fde%2Faccept-invitation%2Finv_1'
		});
	});

	it('hands the invitation id to a signed-in visitor', () => {
		expect(outcome(() => load(event('en', 'token')))).toEqual({
			value: { invitationId: 'inv_1' }
		});
	});
});
