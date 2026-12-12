import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import en from '@repo/product-config/src/i18n/en.json';
import type { AdminUserData } from '@repo/backend/confect/admin/types.ts';
import { REOPEN_COOLDOWN_MS } from '@repo/backend/confect/account/reopenCooldown.ts';
import type { ActionEvent } from './data-table-actions.svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('@tolgee/svelte', async () => {
	const { translation } = await import('../support/test-fixtures/translation');
	const { default: T } = await import('../support/test-fixtures/translated-key.svelte');
	return { getTranslate: () => ({ t: translation }), T };
});
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: () => {} } }));

const mocks = vi.hoisted(() => ({ onAction: vi.fn<(event: ActionEvent) => void>() }));
vi.mock('../viewer-context', () => ({ getAdminViewerId: () => 'user_viewer' }));
vi.mock('./user-actions-context', () => ({ getUserActionHandler: () => mocks.onAction }));

import { useDictionary } from '../support/test-fixtures/translation';
import RowActions from './data-table-actions.svelte';

const CLOSED_AT = Date.UTC(2026, 11, 5, 14, 2);

const open: AdminUserData = {
	id: 'user_target',
	email: 'target@example.com',
	role: 'user',
	banned: false,
	providers: ['credential']
};
const closed: AdminUserData = { ...open, closedAt: CLOSED_AT };

let component: ReturnType<typeof mount> | undefined;
let props = $state<{ user: AdminUserData; lang: string }>({ user: open, lang: 'en' });

function render(user: AdminUserData, lang = 'en') {
	props = { user, lang };
	component = mount(RowActions, { target: document.body, props });
	flushSync();
}

function openMenu() {
	document
		.querySelector('[data-testid="admin-users-row-actions"]')!
		.dispatchEvent(
			new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
		);
	flushSync();
}

const item = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const reopenItem = () => item('admin-users-action-reopen-account');
const isDisabled = (element: HTMLElement | null) => element?.hasAttribute('data-disabled');

beforeEach(() => {
	useDictionary(en);
	mocks.onAction.mockReset();
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.useRealTimers();
});

describe('users row menu', () => {
	it('offers Close on another open account and hands the row to the page', () => {
		vi.setSystemTime(CLOSED_AT);
		render(open);
		openMenu();

		expect(item('admin-users-action-impersonate')).not.toBeNull();
		expect(reopenItem()).toBeNull();
		item('admin-users-action-close-account')!.click();
		expect(mocks.onAction).toHaveBeenCalledWith({ type: 'openCloseDialog', user: open });
	});

	it('leaves Close off the viewer’s own row', () => {
		render({ ...open, id: 'user_viewer' });
		openMenu();

		expect(item('admin-users-action-impersonate')).not.toBeNull();
		expect(item('admin-users-action-close-account')).toBeNull();
	});

	it('swaps Impersonate, Ban and Close for Reopen on a closed row', () => {
		vi.setSystemTime(CLOSED_AT);
		render(closed);
		openMenu();

		expect(item('admin-users-action-impersonate')).toBeNull();
		expect(item('admin-users-action-ban')).toBeNull();
		expect(item('admin-users-action-close-account')).toBeNull();
		expect(reopenItem()).not.toBeNull();
	});

	it('turns Reopen on when the cooldown ends while the menu is open', () => {
		vi.setSystemTime(CLOSED_AT);
		render(closed, 'de');
		openMenu();

		expect(isDisabled(reopenItem())).toBe(true);
		const expected = new Intl.DateTimeFormat('de', {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		}).format(CLOSED_AT + REOPEN_COOLDOWN_MS);
		expect(item('admin-users-reopen-available-at')!.textContent!.trim()).toBe(
			`Available at ${expected}`
		);

		vi.advanceTimersByTime(REOPEN_COOLDOWN_MS - 1);
		flushSync();
		expect(isDisabled(reopenItem())).toBe(true);

		vi.advanceTimersByTime(1);
		flushSync();
		expect(isDisabled(reopenItem())).toBe(false);
		expect(item('admin-users-reopen-available-at')).toBeNull();
		reopenItem()!.click();
		expect(mocks.onAction).toHaveBeenCalledWith({ type: 'openReopenDialog', user: closed });
	});

	it('shows Reopen enabled for an account closed longer than the cooldown', () => {
		vi.setSystemTime(CLOSED_AT + REOPEN_COOLDOWN_MS);
		render(closed);
		openMenu();

		expect(isDisabled(reopenItem())).toBe(false);
	});

	it('returns to open controls and drops the timer when the row reopens', () => {
		vi.setSystemTime(CLOSED_AT);
		render(closed);
		expect(vi.getTimerCount()).toBe(1);

		props.user = open;
		flushSync();

		expect(vi.getTimerCount()).toBe(0);
		openMenu();
		expect(reopenItem()).toBeNull();
		expect(item('admin-users-action-close-account')).not.toBeNull();
	});
});
