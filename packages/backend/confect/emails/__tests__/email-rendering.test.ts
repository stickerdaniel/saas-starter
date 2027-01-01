import { describe, it, expect, vi } from 'vitest';

// Mock the validated email capability before importing templates.
vi.mock('#lib/confect/env.js', () => ({
	requireEmailConfiguration: () => ({
		apiKey: 'configured',
		sender: 'test@example.com',
		assetUrl: 'https://test.example.com'
	})
}));

import {
	nestEmailDarkRules,
	nestEmailDarkStyles,
	sanitizeEmailCss
} from '@repo/emails/testing/src/email-css.ts';
import {
	STATIC_TRANSLATIONS,
	SUPPORTED_LOCALES
} from '@repo/product-config/src/i18n/static-translations.generated.ts';
import type {
	NewUserSignupNotificationEmailData,
	RenderedEmail,
	SupportRateLimitAlertEmailData
} from '@repo/emails/src/templates/types.ts';
import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
import {
	renderVerificationEmail,
	renderPasswordResetEmail,
	renderOrganizationInvitationEmail,
	renderAdminReplyNotificationEmail,
	renderEmailChangeEmail,
	renderNewTicketAdminNotificationEmail,
	renderNewUserSignupNotificationEmail,
	renderSupportRateLimitAlertEmail
} from '#lib/confect/emails/templates.js';

const ASSET_URL = 'https://test.example.com';
const legalCompanyName: string = LEGAL_CONFIG.companyName;
const footerName = legalCompanyName || LEGAL_CONFIG.operatorName;

type EmailStrings = (typeof STATIC_TRANSLATIONS)[(typeof SUPPORTED_LOCALES)[number]]['email'];

interface RendererCase {
	name: string;
	render: (locale: string) => RenderedEmail;
	/** The link the reader is asked to follow, with the localized text it must carry. */
	action?: { href: string; text: (strings: EmailStrings) => string };
	/** Localized copy the reader must see in the HTML body and in the plain text. */
	copy: (strings: EmailStrings) => string[];
	/** Caller values that must reach both outputs unchanged. */
	values: string[];
}

/** Interpolates `{name}` parameters the way the translation files write them. */
function fill(message: string, params: Record<string, string | number>): string {
	return message.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key]));
}

function collapse(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

/** Text a reader sees, leaving out the hidden inbox preview line. */
function visibleText(body: HTMLElement): string {
	const copy = body.cloneNode(true) as HTMLElement;
	for (const element of copy.querySelectorAll<HTMLElement>('*')) {
		if (element.style.display === 'none') element.remove();
	}
	return collapse(copy.textContent ?? '');
}

// Caller values carry markup characters so that escaping failures change what a reader sees.
const markupName = `O'Brien <Ops> & "Co"`;
const verificationUrl = 'https://app.example.com/verify?token=a1&next=/app';
const resetUrl = 'https://app.example.com/reset?token=a1&next=/app';
// Differs from every expiry the other cases pass, so a renderer ignoring the caller's value fails.
const expiryMinutes = 45;
const invitationUrl = 'https://app.example.com/en/accept-invitation/inv_7?from=mail&x=1';
const deepLink = 'https://app.example.com/support?thread=7&view=full';
const adminDashboardLink = 'https://app.example.com/admin/support?ticket=7&tab=open';
const messagePreview = `It's <b>fixed</b> & "done"`;
const ticketMessage = { text: `<b>Help</b> & 'thanks'`, timestamp: 'Jan 15, 10:30 AM' };
const signup: NewUserSignupNotificationEmailData = {
	userName: markupName,
	userEmail: 'max+ops@example.com',
	signupMethod: 'Email',
	signupTime: 'Jan 15, 2026 at 3:45 PM',
	adminDashboardLink
};
const rateLimitAlert: SupportRateLimitAlertEmailData = {
	bucket: 'supportFileUploadAnon',
	available: 1,
	capacity: 10,
	ratePerHour: 20,
	lowForMinutes: 20,
	cooldownHours: 6,
	adminDashboardLink
};

const renderAdminReply = (text: string, adminName = 'Admin') =>
	renderAdminReplyNotificationEmail({
		replies: [{ adminName, text, hasAttachments: false }],
		deepLink: 'https://example.com'
	});

// Every public renderer reads one generated module through the generated index, so a
// template missing from that index cannot render here.
const RENDERERS: RendererCase[] = [
	{
		name: 'renderVerificationEmail',
		render: (locale) => renderVerificationEmail(verificationUrl, expiryMinutes, locale),
		action: { href: verificationUrl, text: (s) => s.verification.button },
		copy: (s) => [
			s.badge.auth,
			s.verification.title,
			s.verification.description,
			s.verification.intro,
			fill(s.verification.expiry, { expiryMinutes }),
			s.verification.disclaimer
		],
		values: []
	},
	{
		name: 'renderEmailChangeEmail for the current address',
		render: (locale) =>
			renderEmailChangeEmail(
				{ step: 'approval', url: verificationUrl, newEmail: 'ada+new@example.com', expiryMinutes },
				locale
			),
		action: { href: verificationUrl, text: (s) => s.change_approval.button },
		copy: (s) => [
			s.badge.auth,
			s.change_approval.title,
			s.change_approval.description,
			fill(s.change_approval.intro, { newEmail: 'ada+new@example.com' }),
			fill(s.verification.expiry, { expiryMinutes }),
			s.change_approval.disclaimer
		],
		values: ['ada+new@example.com']
	},
	{
		name: 'renderEmailChangeEmail for the new address',
		render: (locale) =>
			renderEmailChangeEmail(
				{
					step: 'confirmation',
					url: verificationUrl,
					newEmail: 'ada+new@example.com',
					expiryMinutes
				},
				locale
			),
		action: { href: verificationUrl, text: (s) => s.change_confirmation.button },
		copy: (s) => [
			s.badge.auth,
			s.change_confirmation.title,
			s.change_confirmation.description,
			s.change_confirmation.intro,
			fill(s.verification.expiry, { expiryMinutes }),
			s.change_confirmation.disclaimer
		],
		values: []
	},
	{
		name: 'renderPasswordResetEmail',
		render: (locale) => renderPasswordResetEmail(resetUrl, markupName, locale),
		action: { href: resetUrl, text: (s) => s.reset_password.button },
		copy: (s) => [
			s.badge.auth,
			s.reset_password.title,
			fill(s.reset_password.greeting, { userName: markupName }),
			s.reset_password.body,
			s.reset_password.expiry,
			s.reset_password.disclaimer
		],
		values: []
	},
	{
		name: 'renderOrganizationInvitationEmail',
		render: (locale) =>
			renderOrganizationInvitationEmail(
				{
					invitationUrl,
					organizationName: markupName,
					inviterName: `Ada <Admin>`,
					expiryHours: 48
				},
				locale
			),
		action: { href: invitationUrl, text: (s) => s.organization_invitation.button },
		copy: (s) => {
			const names = { organizationName: markupName, inviterName: `Ada <Admin>` };
			return [
				s.badge.organization,
				fill(s.organization_invitation.title, names),
				fill(s.organization_invitation.description, names),
				fill(s.organization_invitation.intro, names),
				fill(s.organization_invitation.expiry, { hours: 48 }),
				s.organization_invitation.disclaimer
			];
		},
		values: []
	},
	{
		name: 'renderAdminReplyNotificationEmail',
		render: (locale) =>
			renderAdminReplyNotificationEmail(
				{
					replies: [
						{ adminName: 'Ada', text: messagePreview, hasAttachments: true },
						{ adminName: markupName, text: 'And one more thing', hasAttachments: false }
					],
					deepLink
				},
				locale
			),
		action: { href: deepLink, text: (s) => s.admin_reply.button },
		// Replies go out from AUTH_EMAIL with no replyTo or inbound path, so the
		// email itself must say that answering it does not reach the thread.
		copy: (s) => [
			s.badge.support,
			s.admin_reply.title,
			fill(s.admin_reply.description, { adminName: markupName }),
			s.admin_reply.attachments,
			s.admin_reply.reply_hint,
			s.admin_reply.footer
		],
		values: [messagePreview, 'And one more thing']
	},
	{
		name: 'renderNewTicketAdminNotificationEmail',
		render: (locale) =>
			renderNewTicketAdminNotificationEmail(
				{
					isReopen: false,
					isBareHandoff: false,
					userName: markupName,
					messages: [ticketMessage],
					adminDashboardLink
				},
				locale
			),
		action: { href: adminDashboardLink, text: (s) => s.body.view_admin_dashboard },
		copy: (s) => [
			s.badge.support,
			s.body.ticket_new,
			fill(s.body.ticket_started, { userName: markupName }),
			s.body.ticket_footer
		],
		values: [ticketMessage.timestamp, ticketMessage.text]
	},
	{
		name: 'renderNewUserSignupNotificationEmail',
		render: (locale) => renderNewUserSignupNotificationEmail(signup, locale),
		action: { href: adminDashboardLink, text: (s) => s.body.view_admin_dashboard },
		copy: (s) => [
			s.badge.stats,
			s.new_signup.title,
			s.new_signup.description,
			s.new_signup.label_name,
			s.new_signup.label_email,
			s.new_signup.label_method,
			s.new_signup.label_time,
			s.new_signup.footer
		],
		values: [signup.userName, signup.userEmail, signup.signupMethod, signup.signupTime]
	},
	{
		name: 'renderSupportRateLimitAlertEmail',
		render: (locale) => renderSupportRateLimitAlertEmail(rateLimitAlert, locale),
		action: { href: adminDashboardLink, text: (s) => s.body.view_admin_dashboard },
		copy: (s) => [
			s.badge.alert,
			s.rate_limit_alert.title,
			fill(s.rate_limit_alert.description, { minutes: 20 }),
			s.rate_limit_alert.limit_file_upload,
			fill(s.rate_limit_alert.remaining, { capacity: 10 }),
			fill(s.rate_limit_alert.used, { usedPercent: 90 }),
			fill(s.rate_limit_alert.refill, { ratePerHour: 20 }),
			s.rate_limit_alert.impact,
			fill(s.rate_limit_alert.footer, { hours: 6 })
		],
		values: []
	}
];

describe('Email Template Rendering', () => {
	describe.each(RENDERERS)('$name', ({ render, action, copy, values }) => {
		it.each(SUPPORTED_LOCALES)('delivers the complete %s email', (locale) => {
			const strings = STATIC_TRANSLATIONS[locale].email;
			const { html, text } = render(locale);
			const document = new DOMParser().parseFromString(html, 'text/html');
			const visible = visibleText(document.body);
			const plain = collapse(text);

			expect(document.documentElement.lang).toBe(locale);
			expect(html, 'HTML keeps an unresolved placeholder').not.toMatch(/\{\{\w+\}\}/);
			expect(text, 'Plain text keeps an unresolved placeholder').not.toMatch(/\{\{\w+\}\}/);

			const expected = [...copy(strings), ...values];
			if (action) expected.push(action.text(strings));
			for (const value of expected) {
				expect(value, 'Every locale needs this email copy').toBeTruthy();
				expect(visible, 'HTML body').toContain(collapse(value));
				expect(plain, 'Plain text').toContain(collapse(value));
			}

			if (action) {
				const links = [...document.querySelectorAll('a')].filter(
					(link) => link.getAttribute('href') === action.href
				);
				expect(links.map((link) => collapse(link.textContent ?? ''))).toEqual([
					collapse(action.text(strings))
				]);
				expect(plain).toContain(action.href);
			}

			// The footer's company name links to the product's own origin.
			const companyLinks = [...document.querySelectorAll('p')]
				.filter((paragraph) => collapse(paragraph.textContent ?? '').startsWith('Copyright ©'))
				.flatMap((paragraph) => [...paragraph.querySelectorAll('a')])
				.filter((link) => collapse(link.textContent ?? '') === collapse(footerName));
			expect(
				companyLinks.map((link) => link.getAttribute('href')),
				'Footer company link'
			).toEqual([`${ASSET_URL}/`]);
			expect(
				text
					.split(/\n\s*\n/)
					.map(collapse)
					.find((block) => block.startsWith('Copyright ©')),
				'Plain-text footer company link'
			).toContain(`[${ASSET_URL}/]`);

			const images = [...document.querySelectorAll('img')].map((image) =>
				image.getAttribute('src')
			);
			expect(images.length).toBeGreaterThan(0);
			for (const src of images) {
				expect(src?.startsWith(`${ASSET_URL}/`), `${src} is not served from the asset origin`).toBe(
					true
				);
			}
		});
	});

	it('never leaks the web-only fontless fallback family into delivered emails', () => {
		// fontless appends a "Geist Fallback: Arial" family to the web app's font
		// usages for CLS. Emails build from the same shared font tokens, so a
		// regression that wires that fallback into the --font-* tokens would leak
		// a font family no email client can resolve. Guard the boundary.
		for (const { name, render } of RENDERERS) {
			expect(render('en').html, `${name} leaked the web-only fallback family`).not.toMatch(
				/Geist fallback/i
			);
		}
	});

	it.each([
		{ available: 4, capacity: 30, widths: ['87%', '13%'] },
		{ available: 0, capacity: 30, widths: ['100%', '0%'] },
		// A level above capacity, which the sampler never reports, still fits the track.
		{ available: 40, capacity: 30, widths: ['0%', '100%'] }
	])(
		'sizes the support limit meter for $available of $capacity left',
		({ available, capacity, widths }) => {
			const { html } = renderSupportRateLimitAlertEmail({ ...rateLimitAlert, available, capacity });
			const meter = new DOMParser()
				.parseFromString(html, 'text/html')
				.querySelector('[data-meter]');
			const cells = [...(meter?.querySelectorAll('td') ?? [])];
			expect(cells.map((cell) => cell.getAttribute('width'))).toEqual(widths);
			expect(cells.map((cell) => cell.style.width)).toEqual(widths);
		}
	);

	describe('Email CSS', () => {
		it('removes custom cursor image declarations', () => {
			expect(
				sanitizeEmailCss("body { color: black; cursor: url('/cursor.svg') 4 2, default; }")
			).toBe('body { color: black;  }');
		});

		it('retains ordinary cursor declarations', () => {
			expect(sanitizeEmailCss('a { cursor: pointer; }')).toBe('a { cursor: pointer; }');
		});

		it.each([
			'-webkit-user-select: none; user-select: none;',
			'-webkit-user-select:none;user-select:none',
			'-webkit-user-select : none ; user-select : NONE',
			'-webkit-user-select: none !important; user-select: none!important;',
			'-moz-user-select: none; USER-SELECT: none'
		])('removes unselectable text declarations written as %s', (declarations) => {
			expect(
				sanitizeEmailCss(`body { color: black; ${declarations} }`).replace(/\s+/g, ' ')
			).toMatch(/^body \{ color: black;? \}$/);
		});

		it('retains text selection an email sets on purpose', () => {
			const css = [
				'.code { -webkit-user-select: all; user-select: all; }',
				'.copy { -webkit-user-select: text; user-select: text }',
				"/* user-select: none; */ .label::before { content: 'user-select: none;'; }"
			].join('\n');

			expect(sanitizeEmailCss(css)).toBe(css);
		});

		it('retains all custom variant declarations verbatim', () => {
			const css = [
				'@custom-variant dark (&:is(.dark *));',
				'@custom-variant /* explanation */ dark (&:is(.dark *));',
				'@custom-variant data-open {',
				"\t&[data-state='open'] {",
				'\t\t@slot;',
				'\t}',
				'}',
				'@custom-variant dark { .card { color: black; } }'
			].join('\n');

			expect(sanitizeEmailCss(css)).toBe(css);
		});

		it('retains custom variant text in arbitrary CSS values', () => {
			const css = [
				'.plain { --documentation: @custom-variant dark; color: red; }',
				'.structured { --documentation: fn(a; @custom-variant dark; b); }',
				`.single::before { content: '@custom-variant dark { ; }'; }`,
				`.double::before { content: "escaped \\" @custom-variant dark (&:is(.dark *));"; }`,
				'/* @custom-variant dark (&:is(.dark *)); */'
			].join('\n');

			expect(sanitizeEmailCss(css)).toBe(css);
		});

		it('nests dark rules without reordering them around dark at-rules', () => {
			const css =
				'@media (prefers-color-scheme: dark){.x{color:blue}@supports (display:grid){.x{color:red}}.x{color:green}}';

			expect(nestEmailDarkRules(css)).toBe(
				'.x{@media (prefers-color-scheme: dark){color:blue}}' +
					'@media (prefers-color-scheme: dark){@supports (display:grid){.x{color:red}}}' +
					'.x{@media (prefers-color-scheme: dark){color:green}}'
			);
		});

		it('transforms style blocks whose attributes contain a greater-than sign', () => {
			const html =
				'<style media="screen and (width > 600px)">@media (prefers-color-scheme: dark){.x{color:red}}</style>';

			expect(nestEmailDarkStyles(html).replace(/\s+/g, '')).toBe(
				'<stylemedia="screenand(width>600px)">.x{@media(prefers-color-scheme:dark){color:red}}</style>'
			);
		});
	});

	describe('HTML escaping', () => {
		it('escapes < and > in userName', () => {
			const result = renderPasswordResetEmail(
				'https://example.com/reset',
				'<script>alert(1)</script>'
			);
			expect(result.html).toContain('&lt;script&gt;');
			expect(result.html).not.toContain('<script>alert(1)</script>');
		});

		it('escapes & in URLs', () => {
			const result = renderVerificationEmail('https://example.com?a=1&b=2', 30);
			expect(result.html).toContain('a=1&amp;b=2');
		});

		it('escapes quotes in an admin reply', () => {
			const result = renderAdminReply('He said "hello"');
			expect(result.html).toContain('&quot;hello&quot;');
		});

		it('escapes apostrophes', () => {
			const result = renderPasswordResetEmail('https://example.com', "O'Brien");
			expect(result.html).toContain('O&#39;Brien');
		});

		it('escapes all special characters together', () => {
			const result = renderAdminReply('Test & \'quotes\' "double"', '<Admin>');
			expect(result.html).toContain('&lt;Admin&gt;');
			expect(result.html).toContain('&amp;');
			expect(result.html).toContain('&#39;quotes&#39;');
			expect(result.html).toContain('&quot;double&quot;');
		});
	});

	describe('Default values', () => {
		it('uses the fallback greeting when userName is undefined', () => {
			const result = renderPasswordResetEmail('https://example.com');
			expect(result.html).toContain('Hi,');
			expect(result.text).toContain('Hi,');
		});

		it('uses the fallback greeting when userName is empty string', () => {
			const result = renderPasswordResetEmail('https://example.com', '');
			expect(result.html).toContain('Hi,');
			expect(result.text).toContain('Hi,');
		});
	});

	describe('Localization', () => {
		it('renders English strings by default', () => {
			const result = renderVerificationEmail('https://example.com', 30);
			expect(result.html).toContain('Verify your email');
			expect(result.text).toContain('This link will expire in 30 minutes.');
		});

		it('renders German password reset fallback greeting without userName', () => {
			const result = renderPasswordResetEmail('https://example.com', undefined, 'de');
			expect(result.html).toContain('Hallo,');
		});

		it('uses the handoff empty-state line for a bare handoff with no messages', () => {
			const result = renderNewTicketAdminNotificationEmail(
				{
					isReopen: false,
					isBareHandoff: true,
					userName: 'Max',
					messages: [],
					adminDashboardLink: 'https://example.com/admin/support'
				},
				'en'
			);
			expect(result.html).toContain('The user asked to talk to a human.');
			expect(result.text).toContain('The user asked to talk to a human.');
		});

		it('uses the neutral empty-state line when a non-handoff notification has no messages', () => {
			const result = renderNewTicketAdminNotificationEmail(
				{
					isReopen: true,
					isBareHandoff: false,
					userName: 'Max',
					messages: [],
					adminDashboardLink: 'https://example.com/admin/support'
				},
				'en'
			);
			expect(result.html).toContain('No messages');
			expect(result.html).not.toContain('The user asked to talk to a human.');
		});

		it('falls back to English for unsupported locales', () => {
			const result = renderVerificationEmail('https://example.com', 30, 'xx');
			expect(result.html).toContain('Verify your email');
		});

		it('defaults the html lang attribute to en', () => {
			expect(renderVerificationEmail('https://example.com', 30).html).toContain('lang="en"');
		});

		it('falls back to lang="en" for unsupported locales', () => {
			expect(renderVerificationEmail('https://example.com', 30, 'xx').html).toContain('lang="en"');
		});
	});

	describe('Edge cases', () => {
		it('handles very long URLs', () => {
			const longUrl = 'https://example.com/' + 'a'.repeat(500);
			const result = renderVerificationEmail(longUrl, 30);
			expect(result.html).toContain('https://example.com/');
			expect(result.html).toContain('a'.repeat(100));
		});

		it('handles unicode characters in userName', () => {
			const result = renderPasswordResetEmail('https://example.com', '日本語ユーザー');
			expect(result.html).toContain('日本語ユーザー');
			expect(result.text).toContain('日本語ユーザー');
		});

		it('handles emoji in admin name', () => {
			const result = renderAdminReply('Hello!', 'Admin 👋');
			expect(result.html).toContain('Admin 👋');
			expect(result.text).toContain('Admin 👋');
		});

		it('keeps the line breaks of an admin reply', () => {
			const result = renderAdminReply('Line 1\nLine 2');
			expect(result.html).toContain('Line 1<br>Line 2');
			expect(result.text).toContain('Line 1\nLine 2');
		});

		it('shows the links and lists of an admin reply as the conversation does', () => {
			const result = renderAdminReply(
				'Open [your settings](https://example.com/settings):\n\n- Pick a plan\n- Press **Save**'
			);
			expect(result.html).toContain('<a href="https://example.com/settings">your settings</a>');
			expect(result.html).toMatch(
				/<ul[^>]*><li>Pick a plan<\/li><li>Press <strong>Save<\/strong><\/li><\/ul>/
			);
			expect(result.text).toContain('your settings <https://example.com/settings>');
		});

		it('keeps braces an admin writes', () => {
			const result = renderAdminReply('Write {{deepLink}} there');
			expect(result.html).toContain('Write {{deepLink}} there');
			expect(result.text).toContain('Write {{deepLink}} there');
		});

		it('handles zero expiryMinutes', () => {
			const result = renderVerificationEmail('https://example.com', 0);
			expect(result.html).toContain('This link will expire in 0 minutes.');
			expect(result.text).toContain('This link will expire in 0 minutes.');
		});
	});
});
