import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const NOW = new Date(2026, 10, 27, 15, 30).getTime();
const DAY = 86_400_000;
const AGENTS = {
	mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
	iphone:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'
};

const mutation = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('convex-svelte', async () => {
	const { liveDevices } = await import('./test-fixtures/live-devices.svelte.ts');
	return {
		useConvexClient: () => ({ mutation }),
		useQuery: () => liveDevices
	};
});
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('$app/state', () => ({ page: { data: { lang: 'en' } } }));
vi.mock('svelte-sonner', () => ({ toast: { error: toastError } }));

import DevicesSettingsHarness from './test-fixtures/DevicesSettingsHarness.svelte';
import { liveDevices } from './test-fixtures/live-devices.svelte.ts';

let component: ReturnType<typeof mount> | undefined;

const device = (
	sessionId: string,
	userAgent: string | null,
	lastUsedAt: number,
	isCurrent = false
) => ({ sessionId, userAgent, lastUsedAt, isCurrent });

const rows = () =>
	Array.from(document.querySelectorAll('[data-slot="item"]')).map((item) =>
		['item-title', 'item-description']
			.map((slot) =>
				item.querySelector(`[data-slot="${slot}"]`)?.textContent?.replace(/\s+/g, ' ').trim()
			)
			.join(': ')
	);

const button = (name: string, root: ParentNode = document) => {
	const found = Array.from(root.querySelectorAll('button')).find(
		(element) => (element.ariaLabel ?? element.textContent?.trim()) === name
	);
	if (!found) throw new Error(`No button ${name}`);
	return found;
};

const focusHoldsList = () =>
	document.activeElement !== document.body &&
	document.activeElement?.querySelectorAll('[data-slot="item"]').length === 3;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	mutation.mockReset();
	toastError.mockReset();
	liveDevices.data = [
		device('here', AGENTS.mac, NOW - DAY, true),
		device('phone', AGENTS.iphone, NOW - 60_000),
		device('unknown', null, NOW - 3 * DAY)
	];
	component = mount(DevicesSettingsHarness, { target: document.body });
	await tick();
	await vi.waitFor(() => expect(rows()).toHaveLength(3));
});

afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.useRealTimers();
});

describe('devices settings', () => {
	it('names each device and when it was last used', () => {
		expect(rows()).toEqual([
			'Chrome on macOS This device: Active now',
			'Safari on iPhone: Last used today',
			'Unknown device: Last used 3 days ago'
		]);
	});

	it('keeps a signed-out device in its row and says so', async () => {
		mutation.mockImplementation(async (_reference, { sessionId }) => {
			liveDevices.data = liveDevices.data.filter((live) => live.sessionId !== sessionId);
			return { ok: true };
		});

		button('Sign out Safari on iPhone').click();

		await vi.waitFor(() =>
			expect(rows()).toEqual([
				'Chrome on macOS This device: Active now',
				'Safari on iPhone: Signed out just now',
				'Unknown device: Last used 3 days ago'
			])
		);
		expect(() => button('Sign out Safari on iPhone')).toThrow();
		expect(toastError).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(focusHoldsList()).toBe(true));
	});

	it('keeps the device signed in and reports a failed call', async () => {
		mutation.mockRejectedValue(new Error('offline'));

		button('Sign out Safari on iPhone').click();

		await vi.waitFor(() =>
			expect(toastError).toHaveBeenCalledWith('The device could not be signed out. Try again.')
		);
		expect(rows()[1]).toBe('Safari on iPhone: Last used today');
		await vi.waitFor(() => expect(button('Sign out Safari on iPhone').disabled).toBe(false));
	});

	it('signs the device out on a second try', async () => {
		mutation.mockRejectedValueOnce(new Error('offline'));
		button('Sign out Safari on iPhone').click();
		await vi.waitFor(() => expect(toastError).toHaveBeenCalled());
		await vi.waitFor(() => expect(button('Sign out Safari on iPhone').disabled).toBe(false));
		mutation.mockImplementation(async (_reference, { sessionId }) => {
			liveDevices.data = liveDevices.data.filter((live) => live.sessionId !== sessionId);
			return { ok: true };
		});

		button('Sign out Safari on iPhone').click();

		await vi.waitFor(() => expect(rows()[1]).toBe('Safari on iPhone: Signed out just now'));
		expect(rows()).toHaveLength(3);
	});

	it('offers no sign-out to an admin who impersonates the member', async () => {
		if (component) unmount(component);
		document.body.innerHTML = '';
		liveDevices.data = [device('phone', AGENTS.iphone, NOW - 60_000)];
		component = mount(DevicesSettingsHarness, {
			target: document.body,
			props: { impersonating: true }
		});

		await vi.waitFor(() => expect(rows()).toEqual(['Safari on iPhone: Last used today']));
		expect(document.querySelectorAll('button')).toHaveLength(0);
	});

	it('asks before it signs out everywhere else', async () => {
		mutation.mockImplementation(async () => {
			liveDevices.data = liveDevices.data.filter((live) => live.isCurrent);
			return { ok: true };
		});

		button('Sign out everywhere else').click();
		const dialog = await vi.waitFor(() => {
			const element = document.querySelector('[role="alertdialog"]');
			if (!element) throw new Error('No dialog');
			return element;
		});
		expect(mutation).not.toHaveBeenCalled();
		button('Sign out everywhere else', dialog).click();

		await vi.waitFor(() =>
			expect(rows()).toEqual([
				'Chrome on macOS This device: Active now',
				'Safari on iPhone: Signed out just now',
				'Unknown device: Signed out just now'
			])
		);
		await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
		expect(() => button('Sign out everywhere else')).toThrow();
		await vi.waitFor(() => expect(focusHoldsList()).toBe(true));
	});
});
