// @vitest-environment node
// The component double stores ArrayBuffer bodies, which Convex values only accept from this realm.
import { inspect } from 'node:util';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import de from '@repo/product-config/src/i18n/de.json';
import en from '@repo/product-config/src/i18n/en.json';
import es from '@repo/product-config/src/i18n/es.json';
import fr from '@repo/product-config/src/i18n/fr.json';
import { createClock, formatDuration } from '../journey/format';
import { enqueueRecipient } from '../../../convex/admin/customerNotifications/send';
import { getRecipientsForNotificationType } from '../../../convex/admin/notificationPreferences/queries';
import {
	deactivateAdminPreferencesHelper,
	syncAdminPreferences
} from '../notificationPreferences/helpers';
import {
	CUSTOMER,
	DAY,
	ENQUEUE,
	HOUR,
	MINUTE,
	PAID,
	SIGNUP,
	configureEmail,
	installResend,
	setupSend,
	type Admin
} from './sendStore.fixtures';

type Registered = { _handler: (ctx: never, args: never) => Promise<unknown> };
const asRegistered = (fn: unknown) => fn as Registered;

/** Every console line the code under test wrote, one entry per call. */
function captureLogs() {
	const lines: string[] = [];
	for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(`${method} ${args.map((arg) => inspect(arg, { depth: 8 })).join(' ')}`);
		});
	}
	return lines;
}

const consoleCall = (method: string, ...args: unknown[]) =>
	`${method} ${args.map((arg) => inspect(arg, { depth: 8 })).join(' ')}`;

const fill = (message: string, params: Record<string, string>) =>
	message.replace(/\{(\w+)\}/g, (_, key: string) => params[key] ?? `{${key}}`);

const admins = (...emails: string[]): Admin[] =>
	emails.map((email, index) => ({ id: `admin_${index}`, email }));

type HtmlNode = DefaultTreeAdapterMap['document'] | DefaultTreeAdapterMap['childNode'];

/** The text a reader sees under a parsed node, with entities decoded. */
const textOf = (node: HtmlNode): string =>
	'value' in node ? node.value : 'childNodes' in node ? node.childNodes.map(textOf).join('') : '';

/** The trimmed text of every element that holds no further elements. */
function leafTexts(node: HtmlNode): string[] {
	const elements = ('childNodes' in node ? node.childNodes : []).filter(
		(child) => 'tagName' in child
	);
	return 'tagName' in node && elements.length === 0
		? [textOf(node).trim()]
		: elements.flatMap(leafTexts);
}

beforeEach(() => {
	configureEmail();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe('new customer email from a seeded ledger row', () => {
	/** Free usage, a support contact, the payment, an event exactly at it and one after it. */
	function seedActivity(seed: ReturnType<typeof setupSend>['seed']) {
		seed.captureAll();
		for (const at of [SIGNUP + 6 * MINUTE, SIGNUP + HOUR, PAID - HOUR]) seed.receipt(at);
		seed.receipt(PAID);
		seed.receipt(PAID + HOUR);
		seed.message(SIGNUP + DAY);
		seed.message(SIGNUP + DAY + 2 * HOUR);
		seed.contact(PAID - 4 * HOUR - 25 * MINUTE);
	}

	it('shows what the customer did before paying and counts an event at the payment once', async () => {
		const { store, seed, ledgerRow, send, row, enqueued } = setupSend();
		seedActivity(seed);
		installResend();
		const id = ledgerRow();

		await send(id);

		const [email] = enqueued();
		expect(email?.subject).toBe('New customer: Ada Lovelace paid $10.00');
		const steps = email!.text.split('\n').filter((line) => /\(.*\d\d:\d\d\)$/.test(line));
		expect(steps).toEqual([
			'Signed up (Tue, Oct 6, 09:12)',
			'Sent 3 AI chat messages (09:18)',
			'Sent 2 community messages (Wed, Oct 7, 09:12)',
			'First recorded support contact (Thu, Oct 8, 10:05)',
			'Paid $10.00 (14:30)',
			// The event at the payment, once and after it; the one an hour later is outside the window.
			'Sent 1 AI chat message (14:30)'
		]);
		expect(email!.text).toContain('2 d 5 h: signup to paid');
		expect(email!.text).toContain('3: AI chat messages before paying');
		expect(email!.text).toContain('2: community messages before paying');
		expect(email!.html).toContain('Paid $10.00');
		expect(email!.html).toContain('Pro, monthly');

		const emails = store.docs('resend:emails');
		expect(row(id)).toMatchObject({
			status: 'enqueued',
			emailIds: emails.map((doc) => doc._id),
			enqueuedCount: 1,
			failedCount: 0
		});
		expect(emails[0]).toMatchObject({ to: ['owner@example.com'], subject: email!.subject });
	});

	it('also shows activity after the payment when the send waits for it', async () => {
		const { seed, ledgerRow, send, enqueued } = setupSend();
		seedActivity(seed);
		installResend();

		await send(ledgerRow({ postPaymentMs: 6 * HOUR }));

		const { text } = enqueued()[0]!;
		expect(text).toContain('Sent 3 AI chat messages (09:18)');
		expect(text).toContain('Sent 2 AI chat messages (14:30)\n  First 14:30, last 15:30');
		// The tile still counts what happened before paying.
		expect(text).toContain('3: AI chat messages before paying');
	});

	it('shows a dash in a tile with nothing recorded and keeps the reason in the notes and text', async () => {
		const { ledgerRow, send, enqueued } = setupSend();
		installResend();

		await send(ledgerRow());

		const { html, text } = enqueued()[0]!;
		const document = parse(html);
		expect(leafTexts(document).filter((shown) => shown === '–')).toHaveLength(2);
		expect(textOf(document)).toContain('AI chat messages: not recorded yet.');
		expect(text).toContain('not recorded yet: AI chat messages before paying');
		expect(text).toContain('2 d 5 h: signup to paid');
	});
});

describe('private data stays out of the email path', () => {
	const PRIVATE = ['PRIVATE-community-body', 'PRIVATE-support-text', 'PRIVATE-provider-text'];

	it.each([
		['every source loads', false],
		['a source read and one enqueue fail with private text', true]
	])('%s', async (_name, failing) => {
		const logs = captureLogs();
		const { store, seed, ledgerRow, send, row } = setupSend({
			admins: admins('owner@example.com', 'second@example.com'),
			functions: failing
				? {
						'admin/journey/sources/support:read': asRegistered({
							_handler: async () => {
								throw new Error(`read failed: ${PRIVATE[1]}`);
							}
						})
					}
				: {}
		});
		seed.captureAll();
		seed.message(SIGNUP + HOUR, PRIVATE[0]);
		seed.contact(SIGNUP + 2 * HOUR, PRIVATE[1]);
		installResend(failing ? { to: 'second@example.com', error: PRIVATE[2]! } : undefined);
		const id = ledgerRow();

		await send(id);

		const surfaces = [
			JSON.stringify(store.childArgs(ENQUEUE)),
			JSON.stringify(row(id)),
			JSON.stringify(store.docs('resend:emails')),
			logs.join('\n')
		];
		for (const surface of surfaces) {
			for (const sentinel of PRIVATE) expect(surface).not.toContain(sentinel);
		}
		expect(row(id)?.status).toBe('enqueued');
		if (failing) {
			expect(logs.join('\n')).toContain('journey_source_unavailable');
			expect(logs).toContain(
				consoleCall('error', { code: 'email_enqueue_failed', notificationId: id })
			);
		}
	});
});

describe('recipients and outcomes', () => {
	it('treats a missing toggle as on and an explicit false as off, per type', async () => {
		const { store, preference, ledgerRow, send, enqueued } = setupSend({ admins: [] });
		preference('unset@example.com', { notifyNewCustomers: undefined });
		preference('off@example.com', { notifyNewCustomers: false });
		preference('on@example.com');
		installResend();

		await send(ledgerRow());

		expect(enqueued().map((email) => email.to)).toEqual(['unset@example.com', 'on@example.com']);
		const recipients = (type: string) =>
			store.mutate((ctx) =>
				asRegistered(getRecipientsForNotificationType)._handler(ctx as never, { type } as never)
			);
		expect(await recipients('newCustomers')).toEqual(['unset@example.com', 'on@example.com']);
		expect(await recipients('newSignups')).toEqual([
			'unset@example.com',
			'off@example.com',
			'on@example.com'
		]);
	});

	it('never sends to the preview admin, a demoted admin or a test address', async () => {
		const { preference, ledgerRow, send, enqueued } = setupSend({ admins: [] });
		preference('admin@preview.dev', { userId: 'preview' });
		preference('demoted@example.com', { userId: 'demoted', isAdminUser: false });
		preference('robot@e2e.example.com');
		preference('custom@example.com', { isAdminUser: false });
		installResend();

		await send(ledgerRow());

		expect(enqueued().map((email) => email.to)).toEqual(['custom@example.com']);
	});

	it('keeps an explicit choice through sync, re-promotion and custom-to-admin conversion', async () => {
		const { store, preference } = setupSend({ admins: [] });
		const sync = (userId: string, email: string) =>
			store.mutate((ctx) => syncAdminPreferences(ctx as never, { userId, email }));
		const preferenceOf = (email: string) =>
			store.docs('adminNotificationPreferences').find((doc) => doc.email === email);
		const toggle = (email: string) => preferenceOf(email)?.notifyNewCustomers;

		await sync('fresh', 'fresh@example.com');
		await sync('preview', 'admin@preview.dev');
		expect(preferenceOf('fresh@example.com')).toMatchObject({
			notifyNewCustomers: true,
			notifyCancellations: true
		});
		expect(preferenceOf('admin@preview.dev')).toMatchObject({
			notifyNewCustomers: false,
			notifyCancellations: false
		});

		preference('chose@example.com', { userId: 'chose', notifyNewCustomers: false });
		await sync('chose', 'renamed@example.com');
		await store.mutate((ctx) => deactivateAdminPreferencesHelper(ctx as never, 'chose'));
		await sync('chose', 'renamed@example.com');
		expect(toggle('renamed@example.com')).toBe(false);

		preference('custom@example.com', { isAdminUser: false, notifyNewCustomers: false });
		await sync('converted', 'custom@example.com');
		const converted = store
			.docs('adminNotificationPreferences')
			.find((doc) => doc.email === 'custom@example.com');
		expect(converted).toMatchObject({ userId: 'converted', notifyNewCustomers: false });
	});

	it('skips a customer whose account is gone', async () => {
		const { store, ledgerRow, send, row } = setupSend();
		const sendEmail = installResend();
		const id = ledgerRow();
		store.deleteUser(CUSTOMER);

		await send(id);

		expect(row(id)).toMatchObject({ status: 'skipped', skippedReason: 'owner_deleted' });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('skips a customer whose account has no email like one that is gone', async () => {
		const { ledgerRow, send, row } = setupSend({ customer: { name: 'Ada Lovelace' } });
		const sendEmail = installResend();
		const id = ledgerRow();

		await send(id);

		expect(row(id)).toMatchObject({ status: 'skipped', skippedReason: 'owner_deleted' });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('skips a test customer, unconfigured email and an empty audience', async () => {
		const testCustomer = setupSend({ customer: { email: 'buyer@e2e.example.com' } });
		const noAudience = setupSend({ admins: [] });
		const unconfigured = setupSend();
		const sendEmail = installResend();
		const ids = [testCustomer.ledgerRow(), noAudience.ledgerRow(), unconfigured.ledgerRow()];

		await testCustomer.send(ids[0]!);
		await noAudience.send(ids[1]!);
		vi.unstubAllEnvs();
		await unconfigured.send(ids[2]!);

		expect(testCustomer.row(ids[0]!)).toMatchObject({ skippedReason: 'test_customer' });
		expect(noAudience.row(ids[1]!)).toMatchObject({ skippedReason: 'no_recipients' });
		expect(unconfigured.row(ids[2]!)).toMatchObject({ skippedReason: 'email_unavailable' });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('rejects a direct enqueue while email is unconfigured', async () => {
		const { store } = setupSend();
		const sendEmail = installResend();
		vi.unstubAllEnvs();

		await expect(
			store.mutate(asRegistered(enqueueRecipient), {
				to: 'owner@example.com',
				subject: 'New customer',
				html: '<p>New customer</p>',
				text: 'New customer',
				template: 'new-customer'
			})
		).rejects.toThrow('email_unavailable');
		expect(sendEmail).not.toHaveBeenCalled();
		expect(store.docs('resend:emails')).toEqual([]);
	});

	it('rolls back only the recipient whose component enqueue crosses its write limit', async () => {
		const { store, ledgerRow, send, row } = setupSend({
			admins: admins('a@example.com', 'b@example.com', 'c@example.com')
		});
		installResend({ to: 'b@example.com', error: 'Transaction wrote too many bytes' });
		const id = ledgerRow();

		await send(id);

		const emails = store.docs('resend:emails');
		expect(emails.map((doc) => doc.to)).toEqual([['a@example.com'], ['c@example.com']]);
		// Two content records per committed email, none left from the failed one.
		expect(store.docs('resend:content')).toHaveLength(4);
		expect(row(id)).toMatchObject({
			status: 'enqueued',
			emailIds: emails.map((doc) => doc._id),
			enqueuedCount: 2,
			failedCount: 1
		});
	});

	it('fails the row when every enqueue fails', async () => {
		const { store, ledgerRow, send, row } = setupSend({ admins: admins('a@example.com') });
		installResend({ to: 'a@example.com', error: 'component unavailable' });
		const id = ledgerRow();

		await send(id);

		expect(row(id)).toMatchObject({ status: 'failed', enqueuedCount: 0, failedCount: 1 });
		expect(store.docs('resend:content')).toEqual([]);
	});

	it('sends to at most 20 recipients and flags the cut audience', async () => {
		const logs = captureLogs();
		const { ledgerRow, send, row, enqueued } = setupSend({
			admins: admins(...Array.from({ length: 21 }, (_, i) => `admin${i}@example.com`))
		});
		installResend();
		const id = ledgerRow();

		await send(id);

		expect(enqueued()).toHaveLength(20);
		expect(enqueued().map((email) => email.to)).not.toContain('admin20@example.com');
		expect(row(id)).toMatchObject({ status: 'enqueued', audienceTruncated: true });
		expect(logs).toEqual([consoleCall('warn', { code: 'audience_truncated', notificationId: id })]);
	});

	it('reports an incomplete scan that found nobody instead of an empty audience', async () => {
		const { preference, ledgerRow, send, row } = setupSend({ admins: [] });
		for (let i = 0; i < 500; i++) {
			preference(`off${i}@example.com`, { notifyNewCustomers: false });
		}
		preference('late@example.com');
		const sendEmail = installResend();
		const id = ledgerRow();

		await send(id);

		expect(row(id)).toMatchObject({
			status: 'skipped',
			skippedReason: 'audience_incomplete',
			audienceTruncated: true
		});
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('fails the row when recipient discovery crosses its read limit', async () => {
		const { preference, ledgerRow, send, row } = setupSend({ admins: [] });
		// 400 rows of about 3 KB each read more than discovery's 1 MiB.
		for (let i = 0; i < 400; i++) {
			preference(`${'x'.repeat(3000)}${i}@example.com`, { notifyNewCustomers: false });
		}
		const sendEmail = installResend();
		const id = ledgerRow();

		await send(id);

		expect(row(id)).toMatchObject({ status: 'failed', failedReason: 'audience_unavailable' });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('reads each source once and hands each recipient only its rendered email', async () => {
		const { store, seed, ledgerRow, send, enqueued } = setupSend({
			admins: [
				{ id: 'admin_en', email: 'owner@example.com' },
				{ id: 'admin_de', email: 'max@example.com', locale: 'de' }
			]
		});
		seed.captureAll();
		seed.receipt(SIGNUP + HOUR);
		seed.message(SIGNUP + HOUR);
		installResend();

		await send(ledgerRow());

		const reads = store
			.queryCalls()
			.map((call) => call.name)
			.filter((name) => name.endsWith(':read'));
		expect(reads).toEqual([
			'admin/journey/sources/aiChat:read',
			'admin/journey/sources/community:read',
			'admin/journey/sources/support:read'
		]);
		for (const args of store.childArgs(ENQUEUE)) {
			expect(Object.keys(args).sort()).toEqual(['html', 'subject', 'template', 'text', 'to']);
			for (const value of Object.values(args)) expect(typeof value).toBe('string');
		}
		expect(enqueued().map((email) => email.subject)).toEqual([
			'New customer: Ada Lovelace paid $10.00',
			'Neuer Kunde: Ada Lovelace hat 10,00\u00a0$ bezahlt'
		]);
	});

	it('never sends a finished row again', async () => {
		const { store, ledgerRow, send, row } = setupSend();
		installResend();
		const id = ledgerRow();

		await send(id);
		const finished = row(id);
		await send(id);

		expect(store.docs('resend:emails')).toHaveLength(1);
		expect(row(id)).toEqual(finished);
	});
});

describe('new customer email rendering', () => {
	const COPY = { en, de, es, fr };
	const AMOUNTS = {
		en: '$10.00',
		de: '10,00\u00a0$',
		es: '10,00\u00a0US$',
		fr: '10,00\u00a0$US'
	};

	it('renders every locale in HTML and text', async () => {
		const customer = { name: `O'Brien <Ops>`, email: 'ops@example.com' };
		const { seed, ledgerRow, send, enqueued } = setupSend({
			customer,
			admins: (['en', 'de', 'es', 'fr'] as const).map((locale) => ({
				id: `admin_${locale}`,
				email: `${locale}@example.com`,
				locale
			}))
		});
		seed.captureAll();
		seed.receipt(SIGNUP + HOUR);
		installResend();

		await send(ledgerRow());

		for (const email of enqueued()) {
			const locale = email.to.split('@')[0] as keyof typeof COPY;
			const copy = COPY[locale].email;
			const params = { customer: customer.name, amount: AMOUNTS[locale], timeZone: 'UTC' };
			const milestone = copy.customer_journey.milestone;
			expect(email.subject).toBe(fill(copy.subject.new_customer, params));
			for (const text of [
				fill(copy.new_customer.title, params),
				copy.new_customer.badge,
				fill(copy.new_customer.footer, params),
				milestone.signed_up,
				fill(milestone.paid, params),
				fill(milestone.plan.month, { plan: 'Pro' })
			]) {
				expect(email.text).toContain(text);
			}
			expect(email.html).toContain(
				fill(copy.new_customer.title, { ...params, customer: 'O&#39;Brien &lt;Ops&gt;' })
			);
			expect(email.html).not.toContain('<Ops>');
		}
	});

	it('defines a dark rule for every dark class the journey uses', async () => {
		const { seed, ledgerRow, send, enqueued } = setupSend();
		seed.captureAll();
		seed.receipt(SIGNUP + HOUR);
		seed.contact(SIGNUP + 2 * HOUR);
		installResend();

		await send(ledgerRow());

		const { html } = enqueued()[0]!;
		const used = new Set(
			[...html.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
				match[1]!.split(/\s+/).filter((name) => name.startsWith('dark_'))
			)
		);
		expect(used).toContain('dark_border-zinc-900');
		expect(used).toContain('dark_bg-zinc-700');
		for (const name of used) expect(html).toContain(`.${name} {`);
	});

	it.each([
		['absent', undefined],
		['invalid', 'Mars/Olympus_Mons']
	])('shows times in UTC when ADMIN_TIME_ZONE is %s', async (_name, zone) => {
		if (zone) vi.stubEnv('ADMIN_TIME_ZONE', zone);
		const { ledgerRow, send, enqueued } = setupSend();
		installResend();

		await send(ledgerRow());

		const { text } = enqueued()[0]!;
		expect(text).toContain('Signed up (Tue, Oct 6, 09:12)');
		expect(text).toContain('Paid $10.00 (Thu, Oct 8, 14:30)');
		expect(text).toContain('Times in UTC.');
	});

	it('shows times in ADMIN_TIME_ZONE across a daylight saving change', async () => {
		vi.stubEnv('ADMIN_TIME_ZONE', 'Europe/Berlin');
		const { ledgerRow, send, enqueued } = setupSend();
		installResend();

		// Berlin leaves summer time on Sun, Oct 25, 2026: 21:30 UTC is 23:30, 08:00 UTC is 09:00.
		await send(
			ledgerRow({
				signupAt: Date.UTC(2026, 9, 24, 21, 30),
				payment: { invoiceAt: Date.UTC(2026, 9, 26, 8, 0) }
			})
		);

		const { text } = enqueued()[0]!;
		expect(text).toContain('Signed up (Sat, Oct 24, 23:30)');
		expect(text).toContain('Paid $10.00 (Mon, Oct 26, 09:00)');
		expect(text).toContain('1 d 10 h: signup to paid');
		expect(text).toContain('Times in Europe/Berlin.');
	});
});

/** The rail's step lines of a plain text email: "Title (time)". */
const timedSteps = (text: string) =>
	text.split('\n').filter((line) => /\(.*\d\d:\d\d\)$/.test(line));

/** Tue, Oct 20, 18:45 UTC: 12 d 4 h 15 min after the payment. */
const CANCELED = PAID + 12 * DAY + 4 * HOUR + 15 * MINUTE;

describe('cancellation email from a seeded ledger row', () => {
	it('counts the whole window around the payment and closes the rail with the cancellation', async () => {
		const { store, seed, cancellationRow, sendCancel, row, enqueued } = setupSend();
		seed.captureAll();
		for (const at of [SIGNUP + 6 * MINUTE, SIGNUP + HOUR, PAID - HOUR]) seed.receipt(at);
		for (const at of [PAID + DAY, PAID + 2 * DAY, CANCELED]) seed.receipt(at);
		seed.message(SIGNUP + DAY);
		seed.message(SIGNUP + DAY + 2 * HOUR);
		seed.contact(PAID - 4 * HOUR - 25 * MINUTE);
		// A contact at the very moment of the cancellation still comes before it.
		seed.contact(CANCELED);
		installResend();
		const id = cancellationRow({ canceledAt: CANCELED });

		await sendCancel(id);

		const [email] = enqueued();
		expect(email?.subject).toBe('Cancellation: Ada Lovelace canceled after 12 d 4 h');
		expect(email?.template).toBe('cancellation');
		expect(timedSteps(email!.text)).toEqual([
			'Signed up (Tue, Oct 6, 09:12)',
			'Sent 3 AI chat messages (09:18)',
			'Sent 2 community messages (Wed, Oct 7, 09:12)',
			'First recorded support contact (Thu, Oct 8, 10:05)',
			'Paid $10.00 (14:30)',
			'Sent 3 AI chat messages (Fri, Oct 9, 14:30)',
			'First recorded support contact (Tue, Oct 20, 18:45)',
			'Canceled (18:45)'
		]);
		expect(email!.text).toContain('Canceled (18:45)\n  Access until Sun, Nov 8');
		expect(email!.text).toContain('12 d 4 h: paid to canceled');
		// A cancellation counts its whole window, even one that opens at signup.
		expect(email!.text).toContain('6: AI chat messages');
		expect(email!.text).toContain('2: community messages');
		expect(email!.text).not.toContain('before paying');
		expect(email!.html).not.toContain('before paying');
		expect(row(id)).toMatchObject({
			status: 'enqueued',
			emailIds: store.docs('resend:emails').map((doc) => doc._id),
			enqueuedCount: 1
		});
	});

	it('keeps the milestones before a 30-day window and counts only what happened inside it', async () => {
		const { seed, cancellationRow, sendCancel, enqueued } = setupSend();
		const canceledAt = PAID + 60 * DAY;
		seed.captureAll();
		seed.receipt(SIGNUP + HOUR);
		seed.receipt(PAID + 10 * DAY);
		seed.receipt(canceledAt - 10 * DAY);
		seed.receipt(canceledAt - 5 * DAY);
		// The first contact is older than the window; only its reply is recent.
		seed.contact(PAID + DAY, 'help', canceledAt - DAY);
		installResend();

		await sendCancel(cancellationRow({ canceledAt }));

		const { text, html } = enqueued()[0]!;
		expect(timedSteps(text)).toEqual([
			'Signed up (Tue, Oct 6, 09:12)',
			'Paid $10.00 (Thu, Oct 8, 14:30)',
			'Sent 2 AI chat messages (Fri, Nov 27, 14:30)',
			'Canceled (Mon, Dec 7, 14:30)'
		]);
		expect(text).toContain('60 d: paid to canceled');
		expect(text).toContain('2: AI chat messages');
		expect(text).toContain('Activity from the 30 days before the cancellation.');
		for (const body of [text, textOf(parse(html))]) {
			expect(body).not.toContain('before paying');
			expect(body).not.toMatch(/support/i);
		}
	});

	it('names the window the row was admitted with, not the current lookback', async () => {
		const { seed, cancellationRow, sendCancel, enqueued } = setupSend();
		const canceledAt = PAID + 60 * DAY;
		seed.captureAll();
		seed.receipt(canceledAt - 10 * DAY);
		seed.receipt(canceledAt - 5 * DAY);
		seed.receipt(canceledAt - 4 * DAY);
		installResend();

		// Admitted under a one-week lookback; the policy says 30 days when it sends.
		await sendCancel(cancellationRow({ canceledAt, lookbackMs: 7 * DAY }));

		const { text } = enqueued()[0]!;
		expect(text).toContain('2: AI chat messages');
		expect(text).toContain('Activity from the 7 days before the cancellation.');
	});

	it('says the activity runs from signup when the window opens there', async () => {
		const { cancellationRow, sendCancel, enqueued } = setupSend();
		installResend();

		// Signed up, paid an hour later and canceled the same day.
		await sendCancel(
			cancellationRow({ canceledAt: SIGNUP + 6 * HOUR, payment: { invoiceAt: SIGNUP + HOUR } })
		);

		const { text, html } = enqueued()[0]!;
		for (const body of [text, textOf(parse(html))]) {
			expect(body).toContain('Activity since signup.');
			expect(body).not.toContain('days before');
		}
	});

	it('leaves the access line out when the read had no access end', async () => {
		const { cancellationRow, sendCancel, enqueued } = setupSend();
		installResend();

		await sendCancel(cancellationRow({ canceledAt: CANCELED, accessUntil: null }));

		const { text } = enqueued()[0]!;
		expect(text).toContain('Canceled (Tue, Oct 20, 18:45)');
		expect(text).not.toContain('Access until');
	});

	it('leaves a row of the other episode alone', async () => {
		const { ledgerRow, cancellationRow, send, sendCancel, row } = setupSend();
		const sendEmail = installResend();
		const newCustomer = ledgerRow();
		const cancellation = cancellationRow({ canceledAt: CANCELED });

		await sendCancel(newCustomer);
		await send(cancellation);

		expect(row(newCustomer)?.status).toBe('scheduled');
		expect(row(cancellation)?.status).toBe('scheduled');
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('sends new customers and cancellations to their own recipients', async () => {
		const { store, preference, ledgerRow, cancellationRow, send, sendCancel, enqueued } = setupSend(
			{ admins: [] }
		);
		preference('no-customers@example.com', { notifyNewCustomers: false });
		preference('no-cancellations@example.com', { notifyCancellations: false });
		preference('unset@example.com', {
			notifyNewCustomers: undefined,
			notifyCancellations: undefined
		});
		installResend();

		await send(ledgerRow());
		await sendCancel(cancellationRow({ canceledAt: CANCELED }));

		const sentTo = (template: string) =>
			enqueued()
				.filter((email) => email.template === template)
				.map((email) => email.to);
		expect(sentTo('new-customer')).toEqual(['no-cancellations@example.com', 'unset@example.com']);
		expect(sentTo('cancellation')).toEqual(['no-customers@example.com', 'unset@example.com']);
		const recipients = await store.mutate((ctx) =>
			asRegistered(getRecipientsForNotificationType)._handler(
				ctx as never,
				{ type: 'cancellations' } as never
			)
		);
		expect(recipients).toEqual(['no-customers@example.com', 'unset@example.com']);
	});
});

describe('cancellation email rendering', () => {
	const COPY = { en, de, es, fr };
	const ACCESS_UNTIL = CANCELED + 19 * DAY;

	it('renders every locale in HTML and text', async () => {
		const customer = { name: `O'Brien <Ops>`, email: 'ops@example.com' };
		const { cancellationRow, sendCancel, enqueued } = setupSend({
			customer,
			admins: (['en', 'de', 'es', 'fr'] as const).map((locale) => ({
				id: `admin_${locale}`,
				email: `${locale}@example.com`,
				locale
			}))
		});
		installResend();

		await sendCancel(cancellationRow({ canceledAt: CANCELED, accessUntil: ACCESS_UNTIL }));

		expect(enqueued()).toHaveLength(4);
		for (const email of enqueued()) {
			const locale = email.to.split('@')[0] as keyof typeof COPY;
			const copy = COPY[locale].email;
			const milestone = copy.customer_journey.milestone;
			const params = {
				customer: customer.name,
				duration: formatDuration(CANCELED - PAID, locale),
				date: createClock({ locale, timeZone: 'UTC' }).date(ACCESS_UNTIL),
				timeZone: 'UTC'
			};
			expect(email.subject).toBe(fill(copy.subject.cancellation, params));
			for (const text of [
				copy.cancellation.badge,
				fill(copy.cancellation.title, params),
				// The window opens at signup, 14 d 9 h before the cancellation.
				fill(copy.cancellation.footer_since_signup, params),
				`${params.duration}: ${milestone.paid_to_canceled}`
			]) {
				expect(email.text).toContain(text);
			}
			// The cancellation and its access line are the rail's last step.
			const steps = timedSteps(email.text);
			expect(steps[steps.length - 1]).toMatch(new RegExp(`^${milestone.canceled} \\(`));
			expect(email.text).toContain(
				`${steps[steps.length - 1]}\n  ${fill(milestone.access_until, params)}`
			);
			// Nothing was recorded, so the preview names the duration instead of a count.
			expect(email.html).toContain(fill(copy.cancellation.preview, params));
			expect(email.html).toContain(
				fill(copy.cancellation.title, { ...params, customer: 'O&#39;Brien &lt;Ops&gt;' })
			);
			expect(email.html).not.toContain('<Ops>');
		}
	});
});

describe('lost customer email from a seeded ledger row', () => {
	const COPY = { en, de, es, fr };
	const ENDED = PAID + 60 * DAY;

	it('groups the declined charges by amount and closes the rail with the end', async () => {
		const { seed, lostRow, sendLost, enqueued } = setupSend();
		seed.captureAll();
		seed.receipt(ENDED - 20 * DAY);
		installResend();

		await sendLost(
			lostRow(
				{ endedAt: ENDED, reason: 'payment_failed' },
				{
					failedPayments: [
						{ at: ENDED - 9 * DAY, total: 10, currency: 'usd' },
						{ at: ENDED - 6 * DAY, total: 8, currency: 'usd' },
						{ at: ENDED - 3 * DAY, total: 10, currency: 'usd' },
						{ at: ENDED, total: 10, currency: 'usd' }
					]
				}
			)
		);

		const [email] = enqueued();
		expect(email?.template).toBe('lost-customer');
		expect(timedSteps(email!.text)).toEqual([
			'Signed up (Tue, Oct 6, 09:12)',
			'Paid $10.00 (Thu, Oct 8, 14:30)',
			'Sent 1 AI chat message (Tue, Nov 17, 14:30)',
			'3 payments of $10.00 failed (Sat, Nov 28, 14:30)',
			'Payment of $8.00 failed (Tue, Dec 1, 14:30)',
			'Plan ended (Mon, Dec 7, 14:30)'
		]);
		expect(email!.text).toContain('  Fri, Dec 4, 14:30\n  Mon, Dec 7, 14:30');
		expect(email!.text).toContain('60 d: paid to end of plan');
	});

	it('names the cancellation no email reported before the end', async () => {
		const { lostRow, sendLost, enqueued } = setupSend();
		installResend();
		await sendLost(lostRow({ endedAt: ENDED, canceledAt: ENDED - 12 * DAY, reason: 'canceled' }));
		expect(timedSteps(enqueued()[0]!.text).slice(-2)).toEqual([
			'Canceled (Wed, Nov 25, 14:30)',
			'Plan ended (Mon, Dec 7, 14:30)'
		]);
		expect(enqueued()[0]!.text).toContain('Access until Mon, Dec 7');
	});

	it.each(['payment_failed', 'canceled'] as const)(
		'renders every locale in HTML and text for %s',
		async (reason) => {
			const customer = { name: `O'Brien <Ops>`, email: 'ops@example.com' };
			const { lostRow, sendLost, enqueued } = setupSend({
				customer,
				admins: (['en', 'de', 'es', 'fr'] as const).map((locale) => ({
					id: `admin_${locale}`,
					email: `${locale}@example.com`,
					locale
				}))
			});
			installResend();

			await sendLost(lostRow({ endedAt: ENDED, reason }));

			expect(enqueued()).toHaveLength(4);
			for (const email of enqueued()) {
				const locale = email.to.split('@')[0] as keyof typeof COPY;
				const { lost_customer: copy, customer_journey: journey } = COPY[locale].email;
				const params = {
					customer: customer.name,
					duration: formatDuration(ENDED - PAID, locale),
					plan: 'Pro',
					days: '30',
					timeZone: 'UTC'
				};
				expect(email.subject).toBe(fill(copy.subject[reason], params));
				for (const text of [
					copy.badge,
					fill(copy.title, params),
					fill(copy.footer, params),
					journey.milestone.plan_ended,
					copy.reason[reason]
				]) {
					expect(email.text).toContain(text);
				}
				expect(email.html).toContain(
					fill(copy.title, { ...params, customer: 'O&#39;Brien &lt;Ops&gt;' })
				);
				expect(email.html).not.toContain('<Ops>');
			}
		}
	);
});

describe('returning customer email from a seeded ledger row', () => {
	const COPY = { en, de, es, fr };

	it('covers the time since the earlier plan ended, in every locale', async () => {
		const { seed, ledgerRow, send, enqueued } = setupSend({
			admins: (['en', 'de', 'es', 'fr'] as const).map((locale) => ({
				id: `admin_${locale}`,
				email: `${locale}@example.com`,
				locale
			}))
		});
		const invoiceAt = PAID + 90 * DAY;
		const previousEndedAt = PAID + 30 * DAY;
		seed.captureAll();
		seed.receipt(SIGNUP + HOUR);
		seed.receipt(previousEndedAt + DAY);
		installResend();

		await send(ledgerRow({ previousEndedAt, payment: { invoiceAt } }));

		expect(enqueued()).toHaveLength(4);
		for (const email of enqueued()) {
			const locale = email.to.split('@')[0] as keyof typeof COPY;
			const { returning_customer: copy, customer_journey: journey } = COPY[locale].email;
			const amount = email.subject.replace(
				fill(copy.subject_monthly, {}).split('{amount}')[1]!,
				''
			);
			expect(amount).toContain('10');
			expect(email.text).toContain(copy.badge);
			expect(email.text).toContain(journey.milestone.previous_plan_ended);
			expect(email.text).toContain(
				`${formatDuration(60 * DAY, locale)}: ${journey.milestone.previous_plan_to_paid}`
			);
		}
		const { subject, text } = enqueued()[0]!;
		expect(subject).toBe('Customer is back: Ada Lovelace, $10.00/mo');
		expect(timedSteps(text)).toEqual([
			'Signed up (Tue, Oct 6, 09:12)',
			'Previous plan ended (Sat, Nov 7, 14:30)',
			'Sent 1 AI chat message (Sun, Nov 8, 14:30)',
			'Paid $10.00 (Wed, Jan 6, 14:30)'
		]);
	});

	it('names no billing interval when the payment was for another plan', async () => {
		const { ledgerRow, send, enqueued } = setupSend();
		installResend();
		await send(ledgerRow({ previousEndedAt: SIGNUP + DAY, currentPlanId: 'pro_annual' }));
		expect(enqueued()[0]?.subject).toBe('Customer is back: Ada Lovelace, $10.00');
	});
});
