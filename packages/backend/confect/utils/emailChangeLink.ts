import { extractLocaleFromUrl, type SupportedLocale } from '../i18n/translations';

/** `approval` goes to the current address, `confirmation` to the new one. */
export type EmailChangeStep = 'approval' | 'confirmation';

/**
 * Points a Better Auth link at the page that reports its own step. Better Auth
 * gives both links of an address change the callback of the request, so the page
 * could not tell an approved change from a finished one.
 */
export function emailChangeLink(
	url: string,
	step: EmailChangeStep
): { url: string; locale: SupportedLocale } {
	const link = new URL(url);
	const locale = extractLocaleFromUrl(link.searchParams.get('callbackURL'));
	const page = `/${locale}/email-change`;
	link.searchParams.set('callbackURL', step === 'confirmation' ? `${page}?changed=true` : page);
	return { url: link.href, locale };
}
