import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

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

const passkey = vi.hoisted(() => ({
	listUserPasskeys: vi.fn().mockResolvedValue({ data: [], error: null }),
	addPasskey: vi.fn(),
	deletePasskey: vi.fn()
}));
const toast = vi.hoisted(() =>
	Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() })
);
vi.mock('#lib/auth-client-oauth.js', () => ({ oauthAuthClient: { passkey } }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('$app/state', () => ({ page: { data: { lang: 'en' } } }));
vi.mock('svelte-sonner', () => ({ toast }));

import en from '@repo/product-config/src/i18n/en.json';
import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
import { duringAuthChange } from '#lib/analytics/client.js';
import SecuritySettingsHarness from './test-fixtures/SecuritySettingsHarness.svelte';

let component: ReturnType<typeof mount> | undefined;

async function render(props: { name?: string; language?: string } = {}) {
	component = mount(SecuritySettingsHarness, { target: document.body, props });
	await tick();
	await vi.waitFor(() => expect(document.querySelector('input')).not.toBeNull());
	return component;
}

function nameInput() {
	return document.querySelector<HTMLInputElement>('input')!;
}

async function editName(name: string) {
	nameInput().value = name;
	nameInput().dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
}

async function addPasskey() {
	const button = Array.from(document.querySelectorAll('button')).find((button) =>
		button.textContent?.includes('Add Passkey')
	)!;
	button.click();
	await vi.waitFor(() => expect(passkey.addPasskey).toHaveBeenCalled());
	await tick();
}

beforeEach(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
	vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
		'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
	);
	passkey.addPasskey.mockResolvedValue({ data: { id: 'new-passkey' }, error: null });
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe('suggested passkey names', () => {
	it('prefills and submits the first name and detected device', async () => {
		await render({ name: '  Daniel   Example  ' });
		expect(nameInput().value).toBe('Daniel’s Mac');
		await addPasskey();
		expect(passkey.addPasskey).toHaveBeenCalledWith({ name: 'Daniel’s Mac' });
		expect(nameInput().value).toBe('Daniel’s Mac');
	});

	it.each([['de', 'Mac von Daniel']])(
		'localizes the suggestion in %s',
		async (language, expected) => {
			await render({ language });
			expect(nameInput().value).toBe(expected);
		}
	);

	it('uses a friendly fallback when the profile name is missing', async () => {
		await render({ name: ' ' });
		expect(nameInput().value).toBe('My Mac');
	});

	it('uses the suggestion when the user clears the field', async () => {
		await render();
		await editName('   ');
		await addPasskey();
		expect(passkey.addPasskey).toHaveBeenCalledWith({ name: 'Daniel’s Mac' });
	});

	it('keeps an edited name through profile changes and a failed registration', async () => {
		const view = await render();
		await editName('  Work laptop  ');
		view.setName('Alex Example');
		await tick();
		expect(nameInput().value).toBe('  Work laptop  ');
		passkey.addPasskey.mockResolvedValueOnce({ error: { code: 'AUTH_CANCELLED' } });
		await addPasskey();
		expect(passkey.addPasskey).toHaveBeenLastCalledWith({ name: 'Work laptop' });
		expect(nameInput().value).toBe('  Work laptop  ');
		await addPasskey();
		expect(passkey.addPasskey).toHaveBeenLastCalledWith({ name: 'Work laptop' });
		expect(nameInput().value).toBe('Alex’s Mac');
	});

	it('updates untouched suggestions while preserving edits across language changes', async () => {
		const view = await render();
		view.setName('Alex Example');
		await tick();
		expect(nameInput().value).toBe('Alex’s Mac');
		await editName('Travel key');
		await view.setLanguage('de');
		await tick();
		expect(nameInput().value).toBe('Travel key');
	});
});

describe('adding a passkey', () => {
	it('confirms a stored passkey and refreshes the list', async () => {
		passkey.listUserPasskeys
			.mockResolvedValueOnce({ data: [], error: null })
			.mockResolvedValueOnce({
				data: [{ id: 'new-passkey', name: 'Daniel’s Mac', createdAt: new Date('2026-01-02') }],
				error: null
			});
		await render();
		await addPasskey();
		await vi.waitFor(() => expect(document.body.textContent).toContain('Daniel’s Mac'));
		expect(passkey.listUserPasskeys).toHaveBeenCalledTimes(2);
		expect(toast.success).toHaveBeenCalledWith(en.auth.messages.passkey_added);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it.each([
		[
			'a server code with its own message',
			{ data: null, error: { code: 'SESSION_NOT_FRESH' } },
			en.auth.messages.session_not_fresh
		],
		[
			'an unknown server code',
			{ data: null, error: { code: 'SOMETHING_NEW', status: 500 } },
			en.auth.messages.passkey_add_failed
		],
		['a thrown error', new Error('offline'), en.auth.messages.passkey_add_failed],
		['an empty server response', { data: null, error: null }, en.auth.messages.passkey_add_failed]
	])('reports %s without claiming success', async (_, outcome, message) => {
		if (outcome instanceof Error) passkey.addPasskey.mockRejectedValueOnce(outcome);
		else passkey.addPasskey.mockResolvedValueOnce(outcome);
		await render();
		await addPasskey();
		await vi.waitFor(() => expect(document.body.textContent).toContain(message));
		expect(toast.error).toHaveBeenCalledExactlyOnceWith(message);
		expect(toast.success).not.toHaveBeenCalled();
		expect(haptic.trigger).toHaveBeenCalledWith('error');
		expect(passkey.listUserPasskeys).toHaveBeenCalledOnce();
		expect(document.body.textContent).toContain(en.settings.security.no_passkeys);
	});
});

describe('deleting a passkey', () => {
	type UndoToast = {
		action: { onClick: () => void };
		onAutoClose: () => void;
		onDismiss: () => void;
	};
	type Answer = { data: object | null; error: { status: number } | null };

	const request = (id: string) => [{ id, fetchOptions: { keepalive: true } }];
	const shows = (name: string) => document.body.textContent!.includes(name);
	const nextTask = () => new Promise((resolve) => setTimeout(resolve));

	function store(...names: string[]) {
		passkey.listUserPasskeys.mockResolvedValue({
			data: names.map((name) => ({ id: idOf(name), name, createdAt: new Date('2026-01-02') })),
			error: null
		});
	}

	let run = 0;
	const idOf = (name: string) => `${name}-${run}`;

	async function deletePasskey(name: string): Promise<UndoToast> {
		const row = Array.from(document.querySelectorAll('[data-slot="item"]')).find((item) =>
			item.textContent?.includes(name)
		)!;
		row
			.querySelector<HTMLButtonElement>(`[aria-label="${en.settings.security.delete_passkey}"]`)!
			.click();
		await tick();
		expect(shows(name)).toBe(false);
		return toast.mock.lastCall![1];
	}

	async function openList(...names: string[]) {
		store(...names);
		await render();
		await vi.waitFor(() => expect(names.every(shows)).toBe(true));
	}

	function hidePage() {
		vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
		document.dispatchEvent(new Event('visibilitychange'));
	}

	function signOut() {
		const send = vi.fn<(fetchOptions: { keepalive: true }) => Promise<void>>(async () => {});
		return { send, done: duringAuthChange(send, () => true) };
	}

	beforeEach(() => {
		run += 1;
		toast.mockReturnValue('undo-toast');
		passkey.deletePasskey.mockResolvedValue({ data: {}, error: null });
	});

	afterEach(() => {
		vi.useRealTimers();
		passkey.listUserPasskeys.mockResolvedValue({ data: [], error: null });
	});

	it.each([
		['its toast times out', (undo: UndoToast) => undo.onAutoClose()],
		['its toast is dismissed', (undo: UndoToast) => undo.onDismiss()],
		['the page is hidden or closes', hidePage]
	])('sends one request once %s', async (_, end) => {
		await openList('Old laptop');
		const undo = await deletePasskey('Old laptop');
		expect(passkey.deletePasskey).not.toHaveBeenCalled();
		end(undo);
		await vi.waitFor(() => expect(passkey.deletePasskey).toHaveBeenCalled());
		undo.onDismiss();
		undo.action.onClick();
		hidePage();
		await signOut().done;
		expect(passkey.deletePasskey.mock.calls).toEqual([request(idOf('Old laptop'))]);
		expect(shows('Old laptop')).toBe(false);
	});

	it('takes the undo away when the page is hidden', async () => {
		await openList('Old laptop');
		await deletePasskey('Old laptop');
		hidePage();
		expect(toast.dismiss).toHaveBeenCalledWith('undo-toast');
	});

	it('removes every deleted passkey before the session ends', async () => {
		await openList('Old laptop', 'Old phone', 'Kept key');
		await deletePasskey('Old laptop');
		await deletePasskey('Old phone');
		const answers: Array<(answer: Answer) => void> = [];
		passkey.deletePasskey.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
		const { send, done } = signOut();
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		answers.pop()!({ data: {}, error: null });
		await nextTask();
		expect(send).not.toHaveBeenCalled();
		answers.pop()!({ data: {}, error: null });
		await done;
		expect(send).toHaveBeenCalledOnce();
		expect(passkey.deletePasskey.mock.calls).toEqual([
			request(idOf('Old laptop')),
			request(idOf('Old phone'))
		]);
	});

	it('signs out at once when the tab closes before the removal is answered', async () => {
		await openList('Old laptop');
		await deletePasskey('Old laptop');
		passkey.deletePasskey.mockReturnValue(new Promise(() => {}));
		const { send } = signOut();
		await vi.waitFor(() => expect(passkey.deletePasskey).toHaveBeenCalled());
		await nextTask();
		expect(send).not.toHaveBeenCalled();
		hidePage();
		for (let turn = 0; turn < 10; turn++) await Promise.resolve();
		expect(send).toHaveBeenCalledExactlyOnceWith({ keepalive: true });
	});

	it('signs out after 3 seconds when the removal is never answered', async () => {
		await openList('Old laptop');
		await deletePasskey('Old laptop');
		passkey.deletePasskey.mockReturnValue(new Promise(() => {}));
		vi.useFakeTimers();
		const { send } = signOut();
		await vi.advanceTimersByTimeAsync(2900);
		expect(send).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		expect(send).toHaveBeenCalledOnce();
	});

	it.each([
		['refuses the removal', () => Promise.resolve({ data: null, error: { status: 500 } })],
		['cannot be reached', () => Promise.reject(new Error('offline'))]
	])('lists the passkey again and signs out when the server %s', async (_, answer) => {
		await openList('Old laptop');
		await deletePasskey('Old laptop');
		passkey.deletePasskey.mockImplementation(answer);
		const { send, done } = signOut();
		await done;
		expect(send).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(shows('Old laptop')).toBe(true));
		expect(toast.error).toHaveBeenCalledExactlyOnceWith(en.auth.messages.passkey_delete_failed);
	});

	it('sends no request after an undo', async () => {
		await openList('Old laptop');
		const undo = await deletePasskey('Old laptop');
		undo.action.onClick();
		undo.onDismiss();
		hidePage();
		await signOut().done;
		expect(shows('Old laptop')).toBe(true);
		await nextTask();
		expect(passkey.deletePasskey).not.toHaveBeenCalled();
	});

	it('keeps the other deleted passkey hidden when one is undone', async () => {
		await openList('Old laptop', 'Old phone');
		await deletePasskey('Old laptop');
		const undo = await deletePasskey('Old phone');
		undo.action.onClick();
		await vi.waitFor(() => expect(shows('Old phone')).toBe(true));
		expect(shows('Old laptop')).toBe(false);
	});

	it('lists each passkey once when the undo follows a new passkey', async () => {
		await openList('Old laptop');
		const undo = await deletePasskey('Old laptop');
		store('Old laptop', 'New key');
		await addPasskey();
		await vi.waitFor(() => expect(shows('New key')).toBe(true));
		expect(shows('Old laptop')).toBe(false);
		undo.action.onClick();
		await tick();
		expect(document.querySelectorAll('[data-slot="item"] button')).toHaveLength(2);
		expect(shows('Old laptop')).toBe(true);
	});

	it('keeps the passkey hidden on a second visit until the undo', async () => {
		await openList('Old laptop', 'Kept key');
		const undo = await deletePasskey('Old laptop');
		await unmount(component!);
		await render();
		await vi.waitFor(() => expect(shows('Kept key')).toBe(true));
		expect(shows('Old laptop')).toBe(false);
		undo.action.onClick();
		await vi.waitFor(() => expect(shows('Old laptop')).toBe(true));
	});
});
