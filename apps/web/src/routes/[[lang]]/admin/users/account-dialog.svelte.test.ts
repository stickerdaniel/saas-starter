import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError, type Value } from 'convex/values';
import * as Schema from 'effect/Schema';
import en from '@repo/product-config/src/i18n/en.json';
import type { AdminUserData } from '@repo/backend/confect/admin/types.ts';
import { REOPEN_COOLDOWN_MS } from '@repo/backend/confect/account/reopenCooldown.ts';
import {
	AdminAccessRequired,
	AdminAccessRequiredCodec,
	AdminRefusal,
	AdminRefusalCodec,
	UnauthenticatedCodec
} from '@repo/backend/testing/confect/errorCodecs.ts';
import { Unauthenticated } from '@repo/backend/testing/shared/effect/errors.ts';
import type { ActionEvent } from './data-table-actions.svelte';
import type { PageData } from './$types';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('@tolgee/svelte', async () => {
	const { translation } = await import('../support/test-fixtures/translation');
	const { default: T } = await import('../support/test-fixtures/translated-key.svelte');
	return { getTranslate: () => ({ t: translation }), T };
});
vi.mock('$app/env', () => ({ browser: false, dev: true, building: false }));
vi.mock('$app/state', () => ({
	page: { data: {}, params: {}, url: new URL('http://localhost/en/admin/users') }
}));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: () => {} } }));
vi.mock('../impersonate-user', () => ({ impersonateUser: vi.fn() }));

const mocks = vi.hoisted(() => ({
	action: vi.fn(),
	mutation: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
	onAction: undefined as ((event: ActionEvent) => void) | undefined
}));

vi.mock('convex-svelte', () => ({
	useConvexClient: () => ({ action: mocks.action, mutation: mocks.mutation, query: vi.fn() }),
	useQuery: () => ({ data: undefined, error: undefined, isLoading: false })
}));
vi.mock('svelte-sonner', () => ({ toast: mocks.toast }));
vi.mock('./user-actions-context', () => ({
	setUserActionHandler: (handler: (event: ActionEvent) => void) => {
		mocks.onAction = handler;
	},
	getUserActionHandler: () => mocks.onAction
}));
vi.mock('#lib/tables/convex/create-convex-cursor-table.svelte.ts', () => ({
	createConvexCursorTable: () => ({
		get rows() {
			return live.rows;
		},
		currentUrlState: { search: '' },
		filters: { role: 'all', status: 'all', provider: 'all' },
		pageIndex: 0,
		pageSize: 10,
		pageCount: 1,
		isLoading: false,
		error: null,
		setSort: () => {},
		setFilter: () => {}
	})
}));

import { useDictionary } from '../support/test-fixtures/translation';
import UsersPage from './+page.svelte';
import { isBanActive } from './account-outcomes';

const live = $state({ rows: [] as AdminUserData[] });

const CLOSED_AT = Date.now();

const target: AdminUserData = {
	id: 'user_target',
	name: 'Alex Morgan',
	email: 'alex@example.com',
	role: 'user',
	banned: false,
	providers: ['credential']
};
const closedTarget: AdminUserData = { ...target, closedAt: CLOSED_AT };

const sent = <Type, Encoded extends Value>(codec: Schema.Codec<Type, Encoded>, error: Type) =>
	new ConvexError(Schema.encodeSync(codec)(error));
const refused = (code: AdminRefusal['code']) => sent(AdminRefusalCodec, new AdminRefusal({ code }));

let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	useDictionary(en);
	mocks.action.mockReset();
	mocks.mutation.mockReset();
	mocks.toast.error.mockReset();
	mocks.toast.success.mockReset();
	live.rows = [];
	vi.spyOn(console, 'error').mockImplementation(() => {});
	component = mount(UsersPage, {
		target: document.body,
		props: { data: { lang: 'en', oauthProviders: { google: false, github: false } } as PageData }
	});
	flushSync();
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const isOpen = () => byTestId('admin-account-dialog')?.getAttribute('data-state') === 'open';
const errorText = () => byTestId('admin-account-dialog-error')?.textContent?.trim();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function confirm(event: ActionEvent) {
	mocks.onAction!(event);
	flushSync();
	byTestId('admin-account-dialog-confirm')!.click();
	await settle();
	flushSync();
}

const call = (mock: typeof mocks.action) => {
	const [reference, args] = mock.mock.calls[0] as [FunctionReference<'action'>, object];
	return [getFunctionName(reference), args];
};

const reopenTime = (closedAt: number) =>
	new Intl.DateTimeFormat('en', {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	}).format(closedAt + REOPEN_COOLDOWN_MS);
const dialogText = () => byTestId('admin-account-dialog')?.textContent ?? '';

describe('closing an account from the users page', () => {
	it('tells the admin that paid time left on a cancelled subscription is lost', () => {
		mocks.onAction!({ type: 'openCloseDialog', user: target });
		flushSync();

		expect(dialogText()).toContain(en.admin.dialog.close_paid_time);
	});

	it('closes the dialog with a toast only after the action reports success', async () => {
		mocks.action.mockResolvedValue({ success: true });
		await confirm({ type: 'openCloseDialog', user: target });

		expect(call(mocks.action)).toEqual(['account/closure:closeAccount', { userId: 'user_target' }]);
		expect(mocks.toast.success).toHaveBeenCalledWith(en.admin.users.toast.closed);
		expect(isOpen()).toBe(false);
	});

	it('turns the dialog into the subscription refusal with no way to confirm', async () => {
		mocks.action.mockResolvedValue({ success: false, code: 'ACTIVE_SUBSCRIPTION' });
		await confirm({ type: 'openCloseDialog', user: target });

		expect(isOpen()).toBe(true);
		expect(byTestId('admin-account-dialog-subscription')!.textContent).toContain(
			'Alex Morgan has an active subscription'
		);
		expect(byTestId('admin-account-dialog-confirm')).toBeNull();
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it.each([
		[{ success: false, code: 'RATE_LIMITED' }, en.admin.users.errors.close_rate_limited],
		[{ success: false, code: 'BILLING_UNAVAILABLE' }, en.admin.users.errors.billing_unavailable]
	])('keeps the dialog open on the returned refusal %o', async (result, message) => {
		mocks.action.mockResolvedValue(result);
		await confirm({ type: 'openCloseDialog', user: target });

		expect(isOpen()).toBe(true);
		expect(errorText()).toBe(message);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it.each([
		[refused('ADMIN_USER_NOT_FOUND'), en.admin.users.errors.user_not_found],
		[refused('ADMIN_CANNOT_CLOSE_OWN_ACCOUNT'), en.admin.users.errors.cannot_close_own_account],
		[refused('ADMIN_ACCOUNT_ALREADY_CLOSED'), en.admin.users.errors.account_already_closed],
		[refused('ADMIN_IMPERSONATION_NOT_ALLOWED'), en.admin.users.errors.impersonation_not_allowed],
		[
			refused('ADMIN_ORGANIZATION_OWNER_REQUIRED'),
			en.admin.users.errors.organization_owner_required
		],
		[
			sent(AdminAccessRequiredCodec, new AdminAccessRequired()),
			en.admin.users.errors.access_required
		],
		[sent(UnauthenticatedCodec, new Unauthenticated()), en.admin.users.errors.signed_out],
		[new Error('network down'), en.admin.users.errors.unknown]
	])('keeps the dialog open on the thrown %s', async (error, message) => {
		mocks.action.mockRejectedValue(error);
		await confirm({ type: 'openCloseDialog', user: target });

		expect(isOpen()).toBe(true);
		expect(errorText()).toBe(message);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it('clears the refusal when the dialog opens for another account', async () => {
		mocks.action.mockResolvedValue({ success: false, code: 'RATE_LIMITED' });
		await confirm({ type: 'openCloseDialog', user: target });
		expect(errorText()).toBeDefined();

		mocks.onAction!({ type: 'openCloseDialog', user: { ...target, id: 'user_other' } });
		flushSync();

		expect(errorText()).toBeUndefined();
	});
});

describe('reopening an account from the users page', () => {
	it('closes the dialog with a toast only after the mutation reports success', async () => {
		mocks.mutation.mockResolvedValue({ success: true });
		await confirm({ type: 'openReopenDialog', user: closedTarget });

		expect(call(mocks.mutation)).toEqual([
			'admin/mutations:reopenAccount',
			{ userId: 'user_target' }
		]);
		expect(mocks.toast.success).toHaveBeenCalledWith(en.admin.users.toast.reopened);
		expect(isOpen()).toBe(false);
	});

	it('keeps the reopen copy true and notes a ban the list shows while the dialog is open', () => {
		live.rows = [closedTarget];
		mocks.onAction!({ type: 'openReopenDialog', user: closedTarget });
		flushSync();
		expect(dialogText()).toContain(
			'Alex Morgan keeps the same password, passkeys and linked accounts. An active ban stays in place.'
		);
		expect(byTestId('admin-account-dialog-ban')).toBeNull();

		live.rows = [{ ...closedTarget, banned: true, banExpires: null }];
		flushSync();

		expect(byTestId('admin-account-dialog-ban')?.textContent?.trim()).toBe(
			'Alex Morgan stays banned and can sign in again only after the ban is lifted.'
		);
	});

	it('notes the ban of the opened row when the list no longer holds the account', () => {
		mocks.onAction!({ type: 'openReopenDialog', user: { ...closedTarget, banned: true } });
		flushSync();

		expect(dialogText()).toContain('An active ban stays in place.');
		expect(byTestId('admin-account-dialog-ban')).not.toBeNull();
	});

	it('keeps the dialog open while cleanup runs', async () => {
		mocks.mutation.mockResolvedValue({ success: false, code: 'CLEANUP_PENDING' });
		await confirm({ type: 'openReopenDialog', user: closedTarget });

		expect(isOpen()).toBe(true);
		expect(errorText()).toBe(en.admin.users.errors.cleanup_pending);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});

	it('names the reopen time of the closure the list shows now, not the one it opened on', async () => {
		const reclosedAt = CLOSED_AT + 10 * 60_000;
		live.rows = [closedTarget];
		mocks.mutation.mockResolvedValue({ success: false, code: 'REOPEN_TOO_EARLY' });
		mocks.onAction!({ type: 'openReopenDialog', user: closedTarget });
		flushSync();
		live.rows = [{ ...closedTarget, closedAt: reclosedAt }];

		byTestId('admin-account-dialog-confirm')!.click();
		await settle();
		flushSync();

		expect(isOpen()).toBe(true);
		expect(errorText()).toBe(`You can reopen this account at ${reopenTime(reclosedAt)}.`);
	});

	it.each([
		['no longer holds the account', []],
		[
			'shows a reopen time that has passed',
			[{ ...closedTarget, closedAt: CLOSED_AT - 2 * 3_600_000 }]
		]
	])('names no time when the list %s', async (_case, rows) => {
		live.rows = rows;
		mocks.mutation.mockResolvedValue({ success: false, code: 'REOPEN_TOO_EARLY' });
		await confirm({ type: 'openReopenDialog', user: closedTarget });

		expect(errorText()).toBe(en.admin.users.errors.reopen_not_yet);
	});

	it.each([
		[refused('ADMIN_USER_NOT_FOUND'), en.admin.users.errors.user_not_found],
		[refused('ADMIN_ACCOUNT_NOT_CLOSED'), en.admin.users.errors.account_not_closed],
		[
			sent(AdminAccessRequiredCodec, new AdminAccessRequired()),
			en.admin.users.errors.access_required
		],
		[sent(UnauthenticatedCodec, new Unauthenticated()), en.admin.users.errors.signed_out],
		[new Error('network down'), en.admin.users.errors.unknown]
	])('keeps the dialog open on the thrown %s', async (error, message) => {
		mocks.mutation.mockRejectedValue(error);
		await confirm({ type: 'openReopenDialog', user: closedTarget });

		expect(isOpen()).toBe(true);
		expect(errorText()).toBe(message);
	});
});

describe('an active ban', () => {
	const now = 1_000_000;
	it.each([
		['without an end', true, null],
		['with an end of 0', true, 0],
		['ending now', true, now],
		['ending later', true, now + 1],
		['that ended', false, now - 1]
	])('treats a ban %s as active: %s', (_case, active, banExpires) => {
		expect(isBanActive({ banned: true, banExpires }, now)).toBe(active);
	});

	it('counts no ban as inactive', () => {
		expect(isBanActive({ banned: false, banExpires: now + 1 }, now)).toBe(false);
	});
});
