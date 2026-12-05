import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import type { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type { MutationCtx } from '@repo/backend/testing/convex/_generated/server.js';
import {
	nextUpdatedAt,
	PREVIEW_ADMIN_EMAIL,
	syncAdminPreferences
} from '@repo/backend/testing/confect/admin/notificationPreferences/helpers.ts';
import type { NotificationRecipient } from '@repo/backend/confect/admin/notificationPreferences/queries.ts';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
// The server entry's SvelteMap is a plain Map; the pending overlay needs the reactive one.
vi.mock('svelte/reactivity', () =>
	vi.importActual<typeof SvelteReactivity>(
		'../../../../../node_modules/svelte/src/reactivity/index-client.js'
	)
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('@tolgee/svelte', async () => {
	const { translation } = await import('../support/test-fixtures/translation');
	const { default: T } = await import('../support/test-fixtures/translated-key.svelte');
	return { getTranslate: () => ({ t: translation }), T };
});
// jsdom has no matchMedia; the row actions' confirm dialog reads reduced motion on import.
vi.hoisted(() => {
	Object.defineProperty(window, 'matchMedia', {
		configurable: true,
		value: (media: string) => ({
			matches: false,
			media,
			addEventListener() {},
			removeEventListener() {}
		})
	});
});
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false }));
vi.mock('$app/navigation', () => ({ goto: async () => {} }));
vi.mock('$app/state', () => ({
	page: { url: new URL('https://example.com/admin/settings') }
}));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: () => {} } }));
// The dialog posts through a remote form, which needs a SvelteKit server.
vi.mock('./add-email-dialog.svelte', () => ({ default: () => {} }));
// The toggle reports through a toast; a rejected update is expected here.
vi.mock('svelte-sonner', () => ({
	toast: { promise: (update: Promise<unknown>) => void update.catch(() => {}) }
}));

import { useDictionary } from '../support/test-fixtures/translation';
import RecipientsTableHarness from './test-fixtures/RecipientsTableHarness.svelte';

type Field = 'notifyNewSupportTickets' | 'notifyNewSignups';
type UpdateArgs = ({ email: string } | { emails: string[] }) & { field: Field; value: boolean };
type PageArgs = { cursor?: string; numItems?: number };
type Operation = {
	name: string;
	args: UpdateArgs;
	resolve: (updatedAt: number) => void;
	reject: (error: Error) => void;
};

const emails = ['first@example.com', 'second@example.com', 'third@example.com'];

const recipient = (email: string, name?: string): NotificationRecipient => ({
	email,
	name,
	isAdminUser: false,
	notifyNewSupportTickets: false,
	notifyUserReplies: false,
	notifyNewSignups: false,
	notifyNewCustomers: false,
	notifyCancellations: false,
	createdAt: 0,
	updatedAt: 0
});

/**
 * A Convex deployment whose query transitions and mutation settlements the test sends.
 * Like the Convex client, it keeps the result of a query whose last subscriber left
 * until the next transition rebuilds the results.
 */
function createServer(initialRows: NotificationRecipient[]) {
	let rows = initialRows;
	const results = new Map<string, unknown>();
	const subscriptions = new Set<{
		queryKey: string;
		name: string;
		args: PageArgs;
		callback: (value: unknown) => void;
		answered: boolean;
	}>();
	const operations: Operation[] = [];
	const key = (name: string, args: unknown) => JSON.stringify([name, args]);
	const answer = (name: string, { cursor, numItems }: PageArgs) => {
		if (name.endsWith(':getNotificationRecipientCount')) return rows.length;
		const start = Number(cursor ?? 0);
		const end = start + (numItems ?? rows.length);
		const isDone = end >= rows.length;
		return { items: rows.slice(start, end), continueCursor: isDone ? null : `${end}`, isDone };
	};

	const client = {
		disabled: false,
		closed: false,
		client: { localQueryResult: (name: string, args: unknown) => results.get(key(name, args)) },
		onUpdate(
			query: FunctionReference<'query'>,
			args: PageArgs,
			callback: (value: unknown) => void
		) {
			const name = getFunctionName(query);
			const subscription = { queryKey: key(name, args), name, args, callback, answered: false };
			subscriptions.add(subscription);
			return () => subscriptions.delete(subscription);
		},
		mutation: (reference: FunctionReference<'mutation'>, args: UpdateArgs) =>
			new Promise<number>((resolve, reject) =>
				operations.push({ name: getFunctionName(reference), args, resolve, reject })
			)
	};

	function write(email: string | string[], field: Field, value: boolean) {
		const written = [email].flat();
		const updatedAt = nextUpdatedAt(rows.filter((row) => written.includes(row.email)));
		rows = rows.map((row) =>
			written.includes(row.email) ? { ...row, [field]: value, updatedAt } : row
		);
		return updatedAt;
	}

	/** Runs the admin sync of a sign-in or role change against the rows, keyed by email. */
	function syncAdmin(userId: string, email: string) {
		const db = {
			query: () => ({
				withIndex: (
					_index: string,
					configure: (q: { eq: (field: string, value: unknown) => unknown }) => unknown
				) => {
					const bounds: Array<[string, unknown]> = [];
					const range = {
						eq: (field: string, value: unknown) => {
							bounds.push([field, value]);
							return range;
						}
					};
					configure(range);
					const match = rows.find((row) =>
						bounds.every(([field, value]) => row[field as keyof NotificationRecipient] === value)
					);
					return { first: async () => (match ? { ...match, _id: match.email } : null) };
				}
			}),
			patch: async (_table: string, id: string, value: Partial<NotificationRecipient>) => {
				rows = rows.map((row) => (row.email === id ? { ...row, ...value } : row));
			}
		};
		return syncAdminPreferences({ db, runQuery: async () => null } as unknown as MutationCtx, {
			userId,
			email
		});
	}

	/** With `known`, the transition answers only the subscriptions the server had already seen. */
	function publish(scope: 'all' | 'known' = 'all') {
		results.clear();
		for (const subscription of subscriptions) {
			if (scope === 'known' && !subscription.answered) continue;
			const value = answer(subscription.name, subscription.args);
			results.set(subscription.queryKey, value);
			subscription.answered = true;
			subscription.callback(value);
		}
	}

	return {
		client: client as unknown as ConvexClient,
		operations,
		operation(index: number) {
			const operation = operations[index];
			if (!operation) throw new Error(`No mutation ${index} was sent`);
			return operation;
		},
		write,
		syncAdmin,
		publish,
		/** Convex resolves a mutation, then hands its queries the transition that contains it. */
		commit(operation: Operation, scope: 'all' | 'known' = 'all') {
			const { args } = operation;
			operation.resolve(write('emails' in args ? args.emails : args.email, args.field, args.value));
			publish(scope);
		}
	};
}

let server: ReturnType<typeof createServer>;
let component: ReturnType<typeof mount> | undefined;

function mountTable(rows: NotificationRecipient[]) {
	server = createServer(rows);
	component = mount(RecipientsTableHarness, {
		target: document.body,
		props: { client: server.client }
	});
	flushSync();
	server.publish();
	flushSync();
}

beforeEach(() => {
	useDictionary(en);
	// jsdom has no ResizeObserver; the email cells measure overflow.
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	mountTable(
		emails.map((email, index) => recipient(email, index === 0 ? 'Ada Lovelace' : undefined))
	);
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

const toggle = (field: Field, email: string) =>
	document.querySelector<HTMLElement>(`[data-testid="toggle-${field}-${email}"]`)!;

const shown = (field: Field) =>
	emails.map((email) => toggle(field, email).getAttribute('aria-checked'));

const click = (field: Field, email: string) => {
	toggle(field, email).click();
	flushSync();
};

const selectAll = () => {
	document.querySelector<HTMLElement>(`[aria-label="${en.admin.users.select_all}"]`)!.click();
	flushSync();
};

const turnPage = async (direction: 'next' | 'prev') => {
	document
		.querySelector<HTMLElement>(`[data-testid="admin-settings-pagination-${direction}"]`)!
		.click();
	await settle();
};

const emailAndName = (email: string) =>
	Array.from(document.querySelectorAll(`[data-testid="recipient-row-${email}"] td`), (cell) =>
		cell.textContent?.trim()
	).slice(1, 3);

const settle = async () => {
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
};

it('shows the target value on every selected row until the update fails', async () => {
	selectAll();
	click('notifyNewSignups', 'second@example.com');

	expect(server.operations.map(({ name, args }) => [name, args])).toEqual([
		[
			'admin/notificationPreferences/mutations:updatePreferences',
			{ emails, field: 'notifyNewSignups', value: true }
		]
	]);
	expect(shown('notifyNewSignups')).toEqual(['true', 'true', 'true']);

	server.operation(0).reject(new Error('Refused third@example.com'));
	await settle();

	expect(shown('notifyNewSignups')).toEqual(['false', 'false', 'false']);
});

it('rolls back only the failed field on rows with another update in flight', async () => {
	selectAll();
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSignups', 'first@example.com');
	expect(shown('notifyNewSignups')).toEqual(['true', 'true', 'true']);

	server.operation(1).reject(new Error('Refused third@example.com'));
	await settle();

	expect(shown('notifyNewSignups')).toEqual(['false', 'false', 'false']);
	expect(shown('notifyNewSupportTickets')).toEqual(['true', 'true', 'true']);
});

it('follows a later server change once the toggle has settled', async () => {
	click('notifyNewSupportTickets', 'first@example.com');
	const updatedAt = server.write('first@example.com', 'notifyNewSupportTickets', true);
	server.publish();
	flushSync();
	server.operation(0).resolve(updatedAt);
	await settle();
	expect(shown('notifyNewSupportTickets')).toEqual(['true', 'false', 'false']);

	server.write('first@example.com', 'notifyNewSupportTickets', false);
	server.write('second@example.com', 'notifyNewSupportTickets', true);
	server.publish();
	flushSync();

	expect(shown('notifyNewSupportTickets')).toEqual(['false', 'true', 'false']);
});

it('keeps the last of three quick toggles while the earlier ones settle', async () => {
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSupportTickets', 'first@example.com');
	expect(server.operations.map(({ args }) => args.value)).toEqual([true, false, true]);

	const shownAfter = [];
	for (const operation of server.operations) {
		server.commit(operation);
		await settle();
		shownAfter.push(shown('notifyNewSupportTickets')[0]);
	}
	expect(shownAfter).toEqual(['true', 'true', 'true']);

	server.write('first@example.com', 'notifyNewSupportTickets', false);
	server.publish();
	flushSync();
	expect(shown('notifyNewSupportTickets')[0]).toBe('false');
});

it('restores the server value only when the last of three quick toggles fails', async () => {
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSupportTickets', 'first@example.com');
	server.operation(0).reject(new Error('Refused'));
	await settle();
	expect(shown('notifyNewSupportTickets')[0]).toBe('true');

	server.commit(server.operation(1));
	await settle();
	expect(shown('notifyNewSupportTickets')[0]).toBe('true');

	server.operation(2).reject(new Error('Refused'));
	await settle();
	expect(shown('notifyNewSupportTickets')[0]).toBe('false');
});

it('shows each recipient email with its name, or a dash without one', () => {
	expect(emails.map((email) => emailAndName(email))).toEqual([
		['first@example.com', 'Ada Lovelace'],
		['second@example.com', '-'],
		['third@example.com', '-']
	]);
});

it('follows a later server change once a bulk update has settled', async () => {
	selectAll();
	click('notifyNewSignups', 'first@example.com');
	server.commit(server.operation(0));
	await settle();
	expect(shown('notifyNewSignups')).toEqual(['true', 'true', 'true']);

	server.write('first@example.com', 'notifyNewSignups', false);
	server.publish();
	flushSync();

	expect(shown('notifyNewSignups')).toEqual(['false', 'true', 'true']);
});

const switchOf = (email: string) =>
	toggle('notifyNewSupportTickets', email)?.getAttribute('aria-checked') ?? 'absent';

const firstSwitch = () => switchOf('first@example.com');

const mountTwoPages = async () => {
	await unmount(component!);
	document.body.replaceChildren();
	mountTable(
		Array.from({ length: 11 }, (_, index) =>
			recipient(index ? `paged${index}@example.com` : 'first@example.com')
		)
	);
};

const leavePageOne = async () => {
	await turnPage('next');
	server.publish();
	await settle();
	expect(firstSwitch()).toBe('absent');
};

it('keeps a toggle that settled on page two over the cached page one', async () => {
	await mountTwoPages();
	click('notifyNewSupportTickets', 'first@example.com');
	await leavePageOne();
	server.commit(server.operation(0));
	await settle();

	await turnPage('prev');
	expect(firstSwitch()).toBe('true');
	server.publish();
	await settle();
	expect(firstSwitch()).toBe('true');

	server.write('first@example.com', 'notifyNewSupportTickets', false);
	server.publish();
	flushSync();
	expect(firstSwitch()).toBe('false');
});

it('keeps the last of three toggles when it settles on page two', async () => {
	await mountTwoPages();
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSupportTickets', 'first@example.com');
	click('notifyNewSupportTickets', 'first@example.com');
	server.commit(server.operation(0));
	await settle();
	server.commit(server.operation(1));
	await settle();
	expect(firstSwitch()).toBe('true');

	await leavePageOne();
	server.commit(server.operation(2));
	await settle();
	await turnPage('prev');
	expect(firstSwitch()).toBe('true');
	server.publish();
	await settle();
	expect(firstSwitch()).toBe('true');
});

it('keeps a settled toggle when a later toggle on the returned page fails', async () => {
	await mountTwoPages();
	click('notifyNewSupportTickets', 'first@example.com');
	await leavePageOne();
	server.commit(server.operation(0));
	await settle();
	await turnPage('prev');

	click('notifyNewSupportTickets', 'first@example.com');
	expect(firstSwitch()).toBe('false');
	server.operation(1).reject(new Error('Refused'));
	await settle();
	expect(firstSwitch()).toBe('true');
	server.publish();
	await settle();
	expect(firstSwitch()).toBe('true');
});

it('keeps a toggle that settles before the returned page has its own rows', async () => {
	await mountTwoPages();
	server.publish();
	await settle();
	click('notifyNewSupportTickets', 'first@example.com');
	await turnPage('next');
	await turnPage('prev');
	expect(firstSwitch()).toBe('true');

	server.commit(server.operation(0), 'known');
	await settle();
	expect(firstSwitch()).toBe('true');
	await new Promise((resolve) => setTimeout(resolve, 25));
	expect(firstSwitch()).toBe('true');

	server.publish();
	await settle();
	expect(firstSwitch()).toBe('true');
	server.write('first@example.com', 'notifyNewSupportTickets', false);
	server.publish();
	flushSync();
	expect(firstSwitch()).toBe('false');
});

it('keeps every recipient of a bulk update that settled on page two', async () => {
	await mountTwoPages();
	selectAll();
	click('notifyNewSupportTickets', 'first@example.com');
	await leavePageOne();
	server.commit(server.operation(0));
	await settle();

	await turnPage('prev');
	expect(['first@example.com', 'paged1@example.com', 'paged9@example.com'].map(switchOf)).toEqual([
		'true',
		'true',
		'true'
	]);
});

it('shows an admin sync that changes a toggle after the toggle settled', async () => {
	await unmount(component!);
	document.body.replaceChildren();
	mountTable([
		{
			...recipient(PREVIEW_ADMIN_EMAIL),
			userId: 'preview-user',
			isAdminUser: true,
			updatedAt: Date.now() + 60_000
		}
	]);
	click('notifyNewSupportTickets', PREVIEW_ADMIN_EMAIL);
	server.commit(server.operation(0));
	await settle();
	expect(switchOf(PREVIEW_ADMIN_EMAIL)).toBe('true');

	await server.syncAdmin('preview-user', PREVIEW_ADMIN_EMAIL);
	server.publish();
	flushSync();
	expect(switchOf(PREVIEW_ADMIN_EMAIL)).toBe('false');
});
