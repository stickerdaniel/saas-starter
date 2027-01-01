/**
 * Fills the email templates through `{{var}}` interpolation. The templates are
 * generated at build time from Svelte components.
 */

import type {
	VerificationEmailData,
	PasswordResetEmailData,
	OrganizationInvitationEmailData,
	AdminReplyNotificationEmailData,
	NewTicketAdminNotificationEmailData,
	NewUserSignupNotificationEmailData,
	NewCustomerAdminNotificationEmailData,
	CancellationAdminNotificationEmailData,
	LostCustomerAdminNotificationEmailData,
	SupportRateLimitAlertEmailData,
	CustomerJourney,
	RenderedEmail
} from '@repo/emails/src/templates/types.ts';
import type { RailRole } from '@repo/emails/src/journey-theme.ts';
import type { EmailChangeStep } from '../schemas/emailChange';
import { buildJourneyTimeline } from './journeyTimeline';
import {
	VERIFICATION_HTML,
	VERIFICATION_TEXT,
	PASSWORDRESET_HTML,
	PASSWORDRESET_TEXT,
	ORGANIZATIONINVITATION_HTML,
	ORGANIZATIONINVITATION_TEXT,
	ADMINREPLYNOTIFICATION_HTML,
	ADMINREPLYNOTIFICATION_TEXT,
	NEWTICKETADMINNOTIFICATION_HTML,
	NEWTICKETADMINNOTIFICATION_TEXT,
	NEWUSERSIGNUPNOTIFICATION_HTML,
	NEWUSERSIGNUPNOTIFICATION_TEXT,
	NEWCUSTOMERADMINNOTIFICATION_HTML,
	NEWCUSTOMERADMINNOTIFICATION_TEXT,
	CANCELLATIONADMINNOTIFICATION_HTML,
	CANCELLATIONADMINNOTIFICATION_TEXT,
	SUPPORTRATELIMITALERT_HTML,
	SUPPORTRATELIMITALERT_TEXT
} from '@repo/emails/src/generated/index.ts';
import { requireEmailConfiguration } from '../env';
import { t, DEFAULT_LOCALE, getValidLocale } from '../i18n/translations';
import { blockHtml, parseEmailMarkup, type EmailBlock } from './founderTemplate';
import { escapeHtml } from './html';

/** Replaces `{{varName}}` patterns. It runs in the Convex runtime, without Node.js dependencies. */
function renderTemplate(template: string, data: Record<string, string | number>): string {
	return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
		const value = data[key];
		return value !== undefined ? String(value) : '';
	});
}

function getBaseUrl(): string {
	return requireEmailConfiguration().assetUrl;
}

export function renderVerificationEmail(
	verificationUrl: VerificationEmailData['verificationUrl'],
	expiryMinutes: VerificationEmailData['expiryMinutes'],
	locale: string = DEFAULT_LOCALE
): RenderedEmail {
	const baseUrl = getBaseUrl();

	const texts = {
		badgeText: t(locale, 'email.badge.auth'),
		titleText: t(locale, 'email.verification.title'),
		descriptionText: t(locale, 'email.verification.description'),
		previewText: t(locale, 'email.verification.preview'),
		introText: t(locale, 'email.verification.intro'),
		buttonText: t(locale, 'email.verification.button'),
		expiryText: t(locale, 'email.verification.expiry', { expiryMinutes }),
		disclaimerText: t(locale, 'email.verification.disclaimer')
	};

	const data = {
		lang: getValidLocale(locale),
		verificationUrl: escapeHtml(verificationUrl),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};
	const textData = { verificationUrl, baseUrl, ...texts };

	return {
		html: renderTemplate(VERIFICATION_HTML, data),
		text: renderTemplate(VERIFICATION_TEXT, textData)
	};
}

/**
 * Renders the two mails of an address change on the verification template: the
 * approval for the current address, then the confirmation for the new one.
 */
export function renderEmailChangeEmail(
	data: { step: EmailChangeStep; url: string; newEmail: string; expiryMinutes: number },
	locale: string = DEFAULT_LOCALE
): RenderedEmail {
	const baseUrl = getBaseUrl();

	const texts = {
		badgeText: t(locale, 'email.badge.auth'),
		...(data.step === 'approval'
			? {
					titleText: t(locale, 'email.change_approval.title'),
					descriptionText: t(locale, 'email.change_approval.description'),
					previewText: t(locale, 'email.change_approval.preview'),
					introText: t(locale, 'email.change_approval.intro', { newEmail: data.newEmail }),
					buttonText: t(locale, 'email.change_approval.button'),
					disclaimerText: t(locale, 'email.change_approval.disclaimer')
				}
			: {
					titleText: t(locale, 'email.change_confirmation.title'),
					descriptionText: t(locale, 'email.change_confirmation.description'),
					previewText: t(locale, 'email.change_confirmation.preview'),
					introText: t(locale, 'email.change_confirmation.intro'),
					buttonText: t(locale, 'email.change_confirmation.button'),
					disclaimerText: t(locale, 'email.change_confirmation.disclaimer')
				}),
		expiryText: t(locale, 'email.verification.expiry', { expiryMinutes: data.expiryMinutes })
	};

	const htmlData = {
		lang: getValidLocale(locale),
		verificationUrl: escapeHtml(data.url),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};

	return {
		html: renderTemplate(VERIFICATION_HTML, htmlData),
		text: renderTemplate(VERIFICATION_TEXT, { verificationUrl: data.url, baseUrl, ...texts })
	};
}

/**
 * Renders the reset mail, or the first-password variant of it.
 *
 * Better Auth sends this mail for an account that signed up through an OAuth
 * provider too, and its link works: `resetPassword` creates the missing
 * credential account. The reset wording does not, because there is no password
 * to reset and none that "will remain unchanged" if the mail was not expected.
 * The template takes every string as a prop, so only the key prefix changes.
 *
 * @param hasPassword - Whether the account has a password to reset today
 */
export function renderPasswordResetEmail(
	resetUrl: PasswordResetEmailData['resetUrl'],
	userName?: PasswordResetEmailData['userName'],
	locale: string = DEFAULT_LOCALE,
	hasPassword: boolean = true
): RenderedEmail {
	const baseUrl = getBaseUrl();
	// Spelled out rather than composed from a prefix, so the orphan-key check can
	// see that both sets are used.
	const keys = hasPassword
		? {
				title: 'email.reset_password.title',
				greeting: 'email.reset_password.greeting',
				greetingFallback: 'email.reset_password.greeting_fallback',
				preview: 'email.reset_password.preview',
				body: 'email.reset_password.body',
				button: 'email.reset_password.button',
				expiry: 'email.reset_password.expiry',
				disclaimer: 'email.reset_password.disclaimer'
			}
		: {
				title: 'email.set_password.title',
				greeting: 'email.set_password.greeting',
				greetingFallback: 'email.set_password.greeting_fallback',
				preview: 'email.set_password.preview',
				body: 'email.set_password.body',
				button: 'email.set_password.button',
				expiry: 'email.set_password.expiry',
				disclaimer: 'email.set_password.disclaimer'
			};

	const texts = {
		badgeText: t(locale, 'email.badge.auth'),
		titleText: t(locale, keys.title),
		greetingText: userName
			? t(locale, keys.greeting, { userName })
			: t(locale, keys.greetingFallback),
		previewText: t(locale, keys.preview),
		bodyText: t(locale, keys.body),
		buttonText: t(locale, keys.button),
		expiryText: t(locale, keys.expiry),
		disclaimerText: t(locale, keys.disclaimer)
	};

	const data = {
		lang: getValidLocale(locale),
		resetUrl: escapeHtml(resetUrl),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};
	const textData = { resetUrl, baseUrl, ...texts };

	return {
		html: renderTemplate(PASSWORDRESET_HTML, data),
		text: renderTemplate(PASSWORDRESET_TEXT, textData)
	};
}

export function renderOrganizationInvitationEmail(
	data: OrganizationInvitationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail & { subject: string } {
	const baseUrl = getBaseUrl();
	const names = { organizationName: data.organizationName, inviterName: data.inviterName };

	const texts = {
		badgeText: t(locale, 'email.badge.organization'),
		titleText: t(locale, 'email.organization_invitation.title', names),
		descriptionText: t(locale, 'email.organization_invitation.description', names),
		previewText: t(locale, 'email.organization_invitation.preview', names),
		introText: t(locale, 'email.organization_invitation.intro', names),
		buttonText: t(locale, 'email.organization_invitation.button'),
		expiryText: t(locale, 'email.organization_invitation.expiry', { hours: data.expiryHours }),
		disclaimerText: t(locale, 'email.organization_invitation.disclaimer')
	};

	const templateData = {
		lang: getValidLocale(locale),
		invitationUrl: escapeHtml(data.invitationUrl),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};
	const textData = { invitationUrl: data.invitationUrl, baseUrl, ...texts };

	return {
		subject: t(locale, 'email.subject.organization_invitation', names),
		html: renderTemplate(ORGANIZATIONINVITATION_HTML, templateData),
		text: renderTemplate(ORGANIZATIONINVITATION_TEXT, textData)
	};
}

export function renderAdminReplyNotificationEmail(
	{ replies, deepLink }: AdminReplyNotificationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail {
	const baseUrl = getBaseUrl();
	const adminName = replies.at(-1)?.adminName ?? '';
	const namesEachReply = new Set(replies.map((reply) => reply.adminName)).size > 1;
	const attachmentsText = t(locale, 'email.admin_reply.attachments');

	const texts = {
		badgeText: t(locale, 'email.badge.support'),
		titleText: t(locale, 'email.admin_reply.title'),
		descriptionText: t(locale, 'email.admin_reply.description', { adminName }),
		previewText: t(locale, 'email.admin_reply.preview', { adminName }),
		buttonText: t(locale, 'email.admin_reply.button'),
		replyHintText: t(locale, 'email.admin_reply.reply_hint'),
		footerText: t(locale, 'email.admin_reply.footer')
	};
	const paragraph = (text: string): { text: string; blocks: EmailBlock[] } => ({
		text,
		blocks: [{ tag: 'p', start: 1, lines: [escapeHtml(text)] }]
	});
	const rendered = replies.map((reply) => {
		const parts = [
			...(namesEachReply ? [paragraph(`${reply.adminName}:`)] : []),
			...(reply.text ? [parseEmailMarkup(reply.text)] : []),
			...(reply.hasAttachments ? [paragraph(attachmentsText)] : [])
		];
		return {
			text: parts.map((part) => part.text).join('\n'),
			html: parts
				.flatMap((part) => part.blocks)
				.map((block, index) =>
					blockHtml(
						block,
						`margin:${index === 0 ? '0' : '12px 0 0'}${block.tag === 'p' ? '' : ';padding-left:24px'}`
					)
				)
				.join('')
		};
	});
	const repliesHtml = rendered
		.map(
			({ html }, index) =>
				`<div style="overflow-wrap:anywhere${index === 0 ? '' : ';border-top:1px solid #e4e4e7;margin-top:12px;padding-top:12px'}">${html}</div>`
		)
		.join('');

	const data = {
		lang: getValidLocale(locale),
		repliesHtml,
		deepLink: escapeHtml(deepLink),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};
	const textData = {
		repliesHtml: rendered.map(({ text }) => text).join('\n\n'),
		deepLink,
		baseUrl,
		...texts
	};

	return {
		html: renderTemplate(ADMINREPLYNOTIFICATION_HTML, data),
		text: renderTemplate(ADMINREPLYNOTIFICATION_TEXT, textData)
	};
}

/** Sent to admins for a handoff, a message on a handed-off ticket, or a reopen. */
export function renderNewTicketAdminNotificationEmail(
	data: NewTicketAdminNotificationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail {
	const baseUrl = getBaseUrl();

	const titleText = data.isReopen
		? t(locale, 'email.body.ticket_reopened')
		: t(locale, 'email.body.ticket_new');
	const descriptionText = data.isReopen
		? t(locale, 'email.body.ticket_message', { userName: data.userName })
		: t(locale, 'email.body.ticket_started', { userName: data.userName });
	const previewText = data.isReopen
		? t(locale, 'email.subject.ticket_reopened', { userName: data.userName })
		: t(locale, 'email.subject.ticket_new', { userName: data.userName });

	const messagesHtml = data.messages
		.map(
			(m, index) => `
		<div style="background-color: #f4f4f5; border-radius: 6px; padding: 12px; margin-bottom: 8px;">
			${index === 0 ? `<span style="display: block; font-size: 12px; color: #71717a; margin-bottom: 4px;">${escapeHtml(m.timestamp)}</span>` : ''}
			<span style="font-size: 14px; color: #18181b;">${escapeHtml(m.text)}</span>
		</div>
	`
		)
		.join('');

	// A bare "Talk to a human" carries no message excerpts, so its empty-state line
	// names the handoff. Every other empty case (a reopen or reply with no text)
	// keeps the neutral wording shared with the rest of the admin ticket email.
	const noMessagesText = t(
		locale,
		data.isBareHandoff ? 'email.body.handoff_no_messages' : 'email.body.no_messages'
	);
	const badgeText = t(locale, 'email.badge.support');
	const buttonText = t(locale, 'email.body.view_admin_dashboard');
	const footerText = t(locale, 'email.body.ticket_footer');
	const templateData = {
		lang: getValidLocale(locale),
		titleText: escapeHtml(titleText),
		descriptionText: escapeHtml(descriptionText),
		previewText: escapeHtml(previewText),
		messagesHtml: messagesHtml || `<p style="color: #71717a;">${escapeHtml(noMessagesText)}</p>`,
		adminDashboardLink: escapeHtml(data.adminDashboardLink),
		baseUrl: escapeHtml(baseUrl),
		badgeText: escapeHtml(badgeText),
		buttonText: escapeHtml(buttonText),
		footerText: escapeHtml(footerText)
	};

	const messagesText = data.messages
		.map((m, index) => (index === 0 ? `[${m.timestamp}] ${m.text}` : m.text))
		.join('\n\n');
	const textData = {
		titleText,
		descriptionText,
		previewText,
		messagesHtml: messagesText || noMessagesText,
		adminDashboardLink: data.adminDashboardLink,
		baseUrl,
		badgeText,
		buttonText,
		footerText
	};

	return {
		html: renderTemplate(NEWTICKETADMINNOTIFICATION_HTML, templateData),
		text: renderTemplate(NEWTICKETADMINNOTIFICATION_TEXT, textData)
	};
}

export function renderNewUserSignupNotificationEmail(
	data: NewUserSignupNotificationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail {
	const baseUrl = getBaseUrl();

	const texts = {
		badgeText: t(locale, 'email.badge.stats'),
		titleText: t(locale, 'email.new_signup.title'),
		descriptionText: t(locale, 'email.new_signup.description'),
		previewText: t(locale, 'email.new_signup.preview', { userEmail: data.userEmail }),
		nameLabel: t(locale, 'email.new_signup.label_name'),
		emailLabel: t(locale, 'email.new_signup.label_email'),
		methodLabel: t(locale, 'email.new_signup.label_method'),
		timeLabel: t(locale, 'email.new_signup.label_time'),
		buttonText: t(locale, 'email.body.view_admin_dashboard'),
		footerText: t(locale, 'email.new_signup.footer')
	};

	const templateData = {
		lang: getValidLocale(locale),
		userName: escapeHtml(data.userName || 'New User'),
		userEmail: escapeHtml(data.userEmail),
		signupMethod: escapeHtml(data.signupMethod),
		signupTime: escapeHtml(data.signupTime),
		adminDashboardLink: escapeHtml(data.adminDashboardLink),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};

	const textData = {
		userName: data.userName || 'New User',
		userEmail: data.userEmail,
		signupMethod: data.signupMethod,
		signupTime: data.signupTime,
		adminDashboardLink: data.adminDashboardLink,
		baseUrl,
		...texts
	};

	return {
		html: renderTemplate(NEWUSERSIGNUPNOTIFICATION_HTML, templateData),
		text: renderTemplate(NEWUSERSIGNUPNOTIFICATION_TEXT, textData)
	};
}

/** ` class="…" style="…"` for a theme role painted as `property`. */
function paintRole(role: RailRole, property: string, style: string): string {
	const className = role.darkClass ? ` class="${escapeHtml(role.darkClass)}"` : '';
	return `${className} style="${escapeHtml(`${style};${property}:${role.color}`)}"`;
}

const TILE_VALUE_STYLE = 'margin:0;font-size:18px;line-height:1.25;font-weight:600';

/**
 * The summary tiles as one filled strip of equal columns split by card-coloured
 * rules, so every column takes the row's height. The fixed table layout keeps
 * the columns equal and wraps a long word instead of widening its column. An
 * unknown tile shows a muted dash, since the coverage notes under the rail
 * give the reason; the plain text keeps the reason.
 */
function renderTiles({ tiles, theme }: CustomerJourney): { html: string; text: string } {
	if (tiles.length === 0) return { html: '', text: '' };
	const width = `${(100 / tiles.length).toFixed(4)}%`;
	const cells = tiles.map((tile, index) => {
		const base = `width:${width};vertical-align:top;padding:14px 12px;overflow-wrap:break-word;word-break:break-word`;
		const cell =
			index === 0
				? ` style="${escapeHtml(base)}"`
				: paintRole(
						theme.tiles.rule,
						'border-left-color',
						`${base};border-left-width:2px;border-left-style:solid`
					);
		const value = tile.unknown
			? `<p${paintRole(theme.tiles.label, 'color', TILE_VALUE_STYLE)}>–</p>`
			: `<p style="${TILE_VALUE_STYLE}">${escapeHtml(tile.value)}</p>`;
		return [
			`<td valign="top"${cell}>`,
			value,
			`<p${paintRole(theme.tiles.label, 'color', 'margin:4px 0 0;font-size:12px;line-height:16px')}>${escapeHtml(tile.label)}</p>`,
			'</td>'
		].join('');
	});
	const strip = paintRole(
		theme.tiles.fill,
		'background-color',
		'margin-bottom:24px;table-layout:fixed;border-radius:6px;border-collapse:separate;border-spacing:0'
	);
	return {
		html: `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation"${strip}><tbody><tr>${cells.join('')}</tr></tbody></table>`,
		text: tiles.map((tile) => `${tile.value}: ${tile.label}`).join('\n')
	};
}

/** The copy around the journey in an admin customer email; the rest is shared. */
type CustomerEmailCopy = {
	subject: string;
	badgeText: string;
	titleText: string;
	footerText: string;
	/** Shown in place of the journey when there is none. */
	journeyUnavailable: string;
};

/**
 * Render an admin customer email. The journey (tiles, the rail and its
 * coverage notes) fills the template's one placeholder; without a journey
 * that placeholder holds the short "unavailable" note.
 */
function renderCustomerEmail(
	template: { html: string; text: string },
	copy: CustomerEmailCopy,
	data: {
		customerEmail: string;
		previewText: string;
		journey: CustomerJourney | null;
		timeZone: string;
		adminDashboardLink: string;
	},
	locale: string
): RenderedEmail & { subject: string } {
	const baseUrl = getBaseUrl();
	const lang = getValidLocale(locale);
	const { journey } = data;

	const texts = {
		badgeText: copy.badgeText,
		titleText: copy.titleText,
		descriptionText: data.customerEmail,
		previewText: data.previewText,
		buttonText: t(locale, 'email.body.view_admin_dashboard'),
		footerText: copy.footerText
	};

	let timeline: { html: string; text: string };
	if (journey) {
		const tiles = renderTiles(journey);
		const rail = buildJourneyTimeline(
			journey.steps,
			journey.notes,
			{ locale: lang, timeZone: data.timeZone },
			journey.theme.rail
		);
		timeline = {
			html: `${tiles.html}${rail.html}`,
			text: [tiles.text, rail.text].filter(Boolean).join('\n\n')
		};
	} else {
		const note = copy.journeyUnavailable;
		timeline = {
			html: `<p class="dark_text-zinc-400" style="margin:0 0 24px;font-size:13px;line-height:20px;color:#71717b">${escapeHtml(note)}</p>`,
			text: note
		};
	}

	const templateData = {
		lang,
		timelineHtml: timeline.html,
		adminDashboardLink: escapeHtml(data.adminDashboardLink),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};
	const textData = {
		// The button follows the placeholder on the same line of the text template.
		timelineHtml: `${timeline.text}\n\n`,
		adminDashboardLink: data.adminDashboardLink,
		baseUrl,
		...texts
	};

	return {
		subject: copy.subject,
		html: renderTemplate(template.html, templateData),
		text: renderTemplate(template.text, textData)
	};
}

type Cadence = NonNullable<NewCustomerAdminNotificationEmailData['returned']>['cadence'];

/** The subject names how often the plan bills only when the payment was for that plan. */
function returningCustomerSubject(
	cadence: Cadence,
	params: { customer: string; amount: string },
	locale: string
): string {
	if (cadence === 'month') return t(locale, 'email.returning_customer.subject_monthly', params);
	if (cadence === 'year') return t(locale, 'email.returning_customer.subject_yearly', params);
	return t(locale, 'email.returning_customer.subject_first_payment', params);
}

/** Sent to admins when a customer's first eligible payment, or the first after an earlier plan, is observed. */
export function renderNewCustomerAdminNotificationEmail(
	data: NewCustomerAdminNotificationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail & { subject: string } {
	const { customer, amount, returned } = data;
	return renderCustomerEmail(
		{ html: NEWCUSTOMERADMINNOTIFICATION_HTML, text: NEWCUSTOMERADMINNOTIFICATION_TEXT },
		{
			subject: returned
				? returningCustomerSubject(returned.cadence, { customer, amount }, locale)
				: t(locale, 'email.subject.new_customer', { customer, amount }),
			badgeText: returned
				? t(locale, 'email.returning_customer.badge')
				: t(locale, 'email.new_customer.badge'),
			titleText: t(locale, 'email.new_customer.title', { customer, amount }),
			footerText: t(locale, 'email.new_customer.footer', { timeZone: data.timeZone }),
			journeyUnavailable: t(locale, 'email.new_customer.journey_unavailable')
		},
		data,
		locale
	);
}

/**
 * Sent to admins when a paying customer's scheduled cancellation is observed.
 * The footer states the period the journey covers.
 */
export function renderCancellationAdminNotificationEmail(
	data: CancellationAdminNotificationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail & { subject: string } {
	const { customer, duration } = data;
	return renderCustomerEmail(
		{
			html: CANCELLATIONADMINNOTIFICATION_HTML,
			text: CANCELLATIONADMINNOTIFICATION_TEXT
		},
		{
			subject: t(locale, 'email.subject.cancellation', { customer, duration }),
			badgeText: t(locale, 'email.cancellation.badge'),
			titleText: t(locale, 'email.cancellation.title', { customer, duration }),
			footerText:
				data.lookbackDays === null
					? t(locale, 'email.cancellation.footer_since_signup', { timeZone: data.timeZone })
					: t(locale, 'email.cancellation.footer', {
							timeZone: data.timeZone,
							days: data.lookbackDays
						}),
			journeyUnavailable: t(locale, 'email.cancellation.journey_unavailable')
		},
		data,
		locale
	);
}

/**
 * Sent to admins when a paid plan ended and no cancellation email announced it.
 * The subject names the reason. Same layout as the cancellation email.
 */
export function renderLostCustomerAdminNotificationEmail(
	data: LostCustomerAdminNotificationEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail & { subject: string } {
	const { customer, duration, plan, reason, lookbackDays, timeZone } = data;
	return renderCustomerEmail(
		{
			html: CANCELLATIONADMINNOTIFICATION_HTML,
			text: CANCELLATIONADMINNOTIFICATION_TEXT
		},
		{
			subject:
				reason === 'payment_failed'
					? t(locale, 'email.lost_customer.subject.payment_failed', { customer, duration })
					: t(locale, 'email.lost_customer.subject.canceled', { customer, duration }),
			badgeText: t(locale, 'email.lost_customer.badge'),
			titleText: t(locale, 'email.lost_customer.title', { customer, plan }),
			footerText:
				lookbackDays === null
					? t(locale, 'email.cancellation.footer_since_signup', { timeZone })
					: t(locale, 'email.lost_customer.footer', { timeZone, days: lookbackDays }),
			journeyUnavailable: t(locale, 'email.cancellation.journey_unavailable')
		},
		data,
		locale
	);
}

// Spelled out rather than composed from the bucket name, so the orphan-key check
// can see that every label is used.
const RATE_LIMIT_ALERT_LIMIT_NAME_KEYS: Record<SupportRateLimitAlertEmailData['bucket'], string> = {
	supportThreadCreateAnon: 'email.rate_limit_alert.limit_thread_create',
	supportFileUploadAnon: 'email.rate_limit_alert.limit_file_upload',
	supportFilePreviewAnon: 'email.rate_limit_alert.limit_file_preview'
};

/** Localized name of a monitored rate limit, shared by the alert body and subject. */
export function getRateLimitAlertLimitName(
	bucket: SupportRateLimitAlertEmailData['bucket'],
	locale: string = DEFAULT_LOCALE
): string {
	return t(locale, RATE_LIMIT_ALERT_LIMIT_NAME_KEYS[bucket]);
}

/** Sent to admins when a global anonymous support rate limit stays nearly used up. */
export function renderSupportRateLimitAlertEmail(
	data: SupportRateLimitAlertEmailData,
	locale: string = DEFAULT_LOCALE
): RenderedEmail {
	const baseUrl = getBaseUrl();
	const limitName = getRateLimitAlertLimitName(data.bucket, locale);
	// Clamped so a level outside 0..capacity still draws a meter that fits its track.
	const usedPercent = Math.min(
		100,
		Math.max(0, Math.round((1 - data.available / data.capacity) * 100))
	);
	const level = { available: data.available, capacity: data.capacity };

	const texts = {
		badgeText: t(locale, 'email.badge.alert'),
		titleText: t(locale, 'email.rate_limit_alert.title'),
		descriptionText: t(locale, 'email.rate_limit_alert.description', {
			minutes: data.lowForMinutes
		}),
		previewText: t(locale, 'email.rate_limit_alert.preview', { limitName, ...level }),
		limitName,
		availableText: String(data.available),
		remainingText: t(locale, 'email.rate_limit_alert.remaining', level),
		usedText: t(locale, 'email.rate_limit_alert.used', { usedPercent }),
		refillText: t(locale, 'email.rate_limit_alert.refill', { ratePerHour: data.ratePerHour }),
		impactText: t(locale, 'email.rate_limit_alert.impact'),
		buttonText: t(locale, 'email.body.view_admin_dashboard'),
		footerText: t(locale, 'email.rate_limit_alert.footer', { hours: data.cooldownHours })
	};

	const templateData = {
		lang: getValidLocale(locale),
		usedPercent,
		unusedPercent: 100 - usedPercent,
		adminDashboardLink: escapeHtml(data.adminDashboardLink),
		baseUrl: escapeHtml(baseUrl),
		...Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, escapeHtml(v)]))
	};
	const textData = { adminDashboardLink: data.adminDashboardLink, baseUrl, ...texts };

	return {
		html: renderTemplate(SUPPORTRATELIMITALERT_HTML, templateData),
		text: renderTemplate(SUPPORTRATELIMITALERT_TEXT, textData)
	};
}
