import type { ComponentProps } from 'svelte';
import type { RailTheme, RailTone, TileTheme } from '../journey-theme';
import type VerificationEmail from './VerificationEmail.svelte';
import type PasswordResetEmail from './PasswordResetEmail.svelte';
import type AdminReplyNotificationEmail from './AdminReplyNotificationEmail.svelte';
import type NewTicketAdminNotificationEmail from './NewTicketAdminNotificationEmail.svelte';
import type NewUserSignupNotificationEmail from './NewUserSignupNotificationEmail.svelte';
import type SupportRateLimitAlertEmail from './SupportRateLimitAlertEmail.svelte';
import type NewCustomerAdminNotificationEmail from './NewCustomerAdminNotificationEmail.svelte';
import type CancellationAdminNotificationEmail from './CancellationAdminNotificationEmail.svelte';

// Extract component prop types
export type VerificationEmailProps = ComponentProps<typeof VerificationEmail>;
export type PasswordResetEmailProps = ComponentProps<typeof PasswordResetEmail>;
export type AdminReplyNotificationEmailProps = ComponentProps<typeof AdminReplyNotificationEmail>;
export type NewTicketAdminNotificationEmailProps = ComponentProps<
	typeof NewTicketAdminNotificationEmail
>;
export type NewUserSignupNotificationEmailProps = ComponentProps<
	typeof NewUserSignupNotificationEmail
>;
export type SupportRateLimitAlertEmailProps = ComponentProps<typeof SupportRateLimitAlertEmail>;
export type NewCustomerAdminNotificationEmailProps = ComponentProps<
	typeof NewCustomerAdminNotificationEmail
>;
export type CancellationAdminNotificationEmailProps = ComponentProps<
	typeof CancellationAdminNotificationEmail
>;

/**
 * Runtime data types for email rendering functions
 * These define what data you pass to the render functions in templates.ts
 */

/**
 * Data required to render a verification email (magic link)
 * @property verificationUrl - URL to verify email
 * @property expiryMinutes - Minutes until the link expires
 */
export type VerificationEmailData = {
	verificationUrl: string;
	expiryMinutes: number;
};

/**
 * Data required to render a password reset email
 * @property resetUrl - URL to the password reset page with token
 * @property userName - User's name for personalization (optional, defaults to "there")
 */
export type PasswordResetEmailData = {
	resetUrl: string;
	userName?: string;
};

/**
 * Data required to render an organization invitation email
 * @property invitationUrl - URL of the accept-invitation page for this invitation
 * @property organizationName - Name of the organization the recipient joins
 * @property inviterName - Name of the member who sent the invitation
 * @property expiryHours - Hours until the invitation expires
 */
export type OrganizationInvitationEmailData = {
	invitationUrl: string;
	organizationName: string;
	inviterName: string;
	expiryHours: number;
};

/**
 * Data required to render an admin reply notification email
 * @property adminName - Name of the admin who replied
 * @property messagePreview - Preview text of the admin's message
 * @property deepLink - URL to view the full conversation
 */
export type AdminReplyNotificationEmailData = {
	adminName: string;
	messagePreview: string;
	deepLink: string;
};

/**
 * Message data for new ticket admin notification
 *
 * @property text - Message text (truncated to 500 chars max)
 * @property timestamp - Formatted timestamp string for display (e.g., "Jan 15, 10:30 AM")
 */
export type NotificationMessage = {
	text: string;
	timestamp: string;
};

/**
 * Data required to render a new ticket admin notification email
 *
 * Sent to admins when:
 * - User clicks "Talk to human" (handoff from AI)
 * - User sends message to a handed-off ticket
 * - User reopens a closed ticket
 *
 * @property isReopen - Whether this is a reopened ticket (true) or new/handoff ticket (false)
 * @property isBareHandoff - True when the user asked for a human with no prior messages,
 *   so the empty-state line reads as a handoff rather than a neutral "no messages"
 * @property userName - User's name or "Anonymous" for anonymous users
 * @property messages - Array of messages to include in the notification
 * @property adminDashboardLink - Link to the admin dashboard for this thread
 */
export type NewTicketAdminNotificationEmailData = {
	isReopen: boolean;
	isBareHandoff: boolean;
	userName: string;
	messages: NotificationMessage[];
	adminDashboardLink: string;
};

/**
 * Data required to render a new user signup notification email
 *
 * Sent to admins when a new user registers on the platform.
 *
 * @property userName - User's display name or "New User" if not provided
 * @property userEmail - User's email address
 * @property signupMethod - How the user signed up ('Email', 'Google', 'GitHub')
 * @property signupTime - Formatted timestamp of when the user signed up
 * @property adminDashboardLink - Link to the admin users page filtered by this user
 */
export type NewUserSignupNotificationEmailData = {
	userName: string;
	userEmail: string;
	signupMethod: 'Email' | 'Google' | 'GitHub';
	signupTime: string;
	adminDashboardLink: string;
};

/**
 * Data required to render a support rate limit alert email
 *
 * Sent to admins when a global anonymous support rate limit stays nearly used up.
 *
 * @property bucket - Which anonymous rate limit is running low
 * @property available - Whole requests left in the bucket when it was sampled
 * @property capacity - Burst capacity of the bucket
 * @property ratePerHour - Sustained refill rate of the bucket
 * @property lowForMinutes - How long the bucket has been sampled as low
 * @property cooldownHours - Minimum hours between two alerts for one bucket
 * @property adminDashboardLink - Link to the admin support dashboard
 */
export type SupportRateLimitAlertEmailData = {
	bucket: 'supportThreadCreateAnon' | 'supportFileUploadAnon' | 'supportFilePreviewAnon';
	available: number;
	capacity: number;
	ratePerHour: number;
	lowForMinutes: number;
	cooldownHours: number;
	adminDashboardLink: string;
};

export type JourneyTile = { label: string; value: string; unknown?: true };

export type RailStep = { at: number; title: string; lines: string[]; tone: RailTone };

export type CustomerJourney = {
	tiles: JourneyTile[];
	steps: RailStep[];
	notes: string[];
	theme: { rail: RailTheme; tiles: TileTheme };
};

/**
 * Data required to render a new customer admin notification email
 *
 * Sent to admins when a customer's first eligible payment is observed, or the
 * first one after an earlier paid plan ended.
 *
 * @property customer - The customer's name, or their email when they have none
 * @property customerEmail - The customer's email address
 * @property amount - The first payment, formatted in its currency
 * @property returned - Set for a customer who paid before, with how often the plan bills when the payment was for the plan that runs now; null for a new customer
 * @property previewText - Inbox preview line
 * @property journey - Tiles and timeline; null renders the email without them
 * @property timeZone - IANA zone every time is shown in, named in the footer
 * @property adminDashboardLink - Link to the admin users page filtered by this customer
 */
export type NewCustomerAdminNotificationEmailData = {
	customer: string;
	customerEmail: string;
	amount: string;
	returned: { cadence: 'month' | 'year' | null } | null;
	previewText: string;
	journey: CustomerJourney | null;
	timeZone: string;
	adminDashboardLink: string;
};

/**
 * Data required to render a cancellation admin notification email
 *
 * Sent to admins when a paying customer's scheduled cancellation is observed.
 *
 * @property customer - The customer's name, or their email when they have none
 * @property customerEmail - The customer's email address
 * @property duration - From the first payment to the cancellation, formatted
 * @property previewText - Inbox preview line
 * @property journey - Tiles and timeline; null renders the email without them
 * @property timeZone - IANA zone every time is shown in, named in the footer
 * @property lookbackDays - How many days before the cancellation the journey covers, or null when it opens at signup
 * @property adminDashboardLink - Link to the admin users page filtered by this customer
 */
export type CancellationAdminNotificationEmailData = {
	customer: string;
	customerEmail: string;
	duration: string;
	previewText: string;
	journey: CustomerJourney | null;
	timeZone: string;
	lookbackDays: number | null;
	adminDashboardLink: string;
};

/**
 * Data required to render a lost customer admin notification email
 *
 * Sent to admins when a paid plan ended without a cancellation email before it.
 *
 * @property plan - Display name of the plan that ended
 * @property reason - Whether the last payment failed or the plan was canceled
 * @property duration - From the first payment to the end of the plan, formatted
 * @property lookbackDays - How many days before the end the journey covers, or null when it opens at signup
 */
export type LostCustomerAdminNotificationEmailData = CancellationAdminNotificationEmailData & {
	plan: string;
	reason: 'payment_failed' | 'canceled';
};

/**
 * Common return type for all email render functions
 */
export type RenderedEmail = {
	html: string;
	text: string;
};
