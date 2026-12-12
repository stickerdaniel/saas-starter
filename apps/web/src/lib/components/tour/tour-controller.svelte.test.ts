import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdmissionSignals } from './admission.svelte.ts';
import type { TourOutcome, TourStatus, TourStepId } from './tours';

vi.mock('$app/env', () => ({ browser: true }));

const SHELL = `
	<button data-sidebar="trigger">Toggle</button>
	<div data-slot="sidebar-inner">
		<div data-sidebar="content">
			<a href="/c" data-testid="sidebar-nav-community-chat">Community</a>
			<a href="/a" data-testid="sidebar-nav-ai-chat">AI</a>
		</div>
		<a href="/admin" data-tour="admin-panel">Admin</a>
		<button id="user-menu-trigger">Ada</button>
	</div>`;

const member: AdmissionSignals = {
	session: { userId: 'ada', role: 'user', impersonated: false },
	interruptions: [],
	sidebarCollapsed: false
};

async function freshDocument() {
	vi.resetModules();
	const admission = await import('./admission.svelte.ts');
	const { AppTour } = await import('./tour-controller.svelte.ts');
	const { APP_SHELL_TOUR } = await import('./tours');
	const reload = await import('#lib/hooks/document-reload.js');
	return { admission, AppTour, APP_SHELL_TOUR, reload };
}

type Loaded = Awaited<ReturnType<typeof freshDocument>>;

const connected: Array<() => void> = [];

function backend(rows = new Map<string, NonNullable<TourStatus>>()) {
	return {
		rows,
		status: vi.fn(async (userId: string): Promise<TourStatus> => rows.get(userId) ?? null),
		progress: vi.fn(async (userId: string, step: TourStepId) => {
			if (typeof rows.get(userId) !== 'string') rows.set(userId, { step });
		}),
		finish: vi.fn(async (userId: string, outcome: TourOutcome) => {
			rows.set(userId, outcome);
		}),
		finishFailed: vi.fn()
	};
}

function sidebar(state: { isMobile?: boolean; open?: boolean; openMobile?: boolean } = {}) {
	const value = { isMobile: false, open: true, openMobile: false, ...state };
	return { ...value, setOpenMobile: vi.fn((open: boolean) => (value.openMobile = open)), value };
}

function setup(loaded: Loaded, options: { signals?: AdmissionSignals; mobile?: boolean } = {}) {
	const api = backend();
	const tour = new loaded.AppTour(loaded.APP_SHELL_TOUR, api);
	const bar = sidebar({ isMobile: options.mobile ?? false });
	const shellSidebar = {
		get isMobile() {
			return bar.value.isMobile;
		},
		get open() {
			return bar.value.open;
		},
		get openMobile() {
			return bar.value.openMobile;
		},
		setOpenMobile: bar.setOpenMobile
	};
	let signals = options.signals ?? member;
	let identity: { userId: string; role: string | undefined; session: string } | null = {
		userId: 'ada',
		role: 'user',
		session: 's1'
	};
	const disconnect = tour.connect({
		sidebar: shellSidebar,
		identity: () => identity,
		sheet: () =>
			bar.value.isMobile && bar.value.openMobile
				? document.querySelector('[data-slot="sidebar-inner"]')
				: null,
		card: () => document.querySelector('[data-testid="tour-card"]')
	});
	connected.push(disconnect);
	tour.identityChanged('ada:s1');
	return {
		tour,
		api,
		bar,
		disconnect,
		admit: () => tour.admit(() => signals),
		setSignals: (next: AdmissionSignals) => (signals = next),
		setIdentity: (next: typeof identity) => (identity = next)
	};
}

async function settle(admit: () => void, until: () => boolean) {
	await vi.waitFor(() => {
		admit();
		expect(until()).toBe(true);
	});
}

const frames = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

beforeEach(() => {
	document.body.innerHTML = SHELL;
	delete document.documentElement.dataset.tourAdmission;
	Object.defineProperty(Element.prototype, 'checkVisibility', {
		value: () => true,
		configurable: true
	});
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
		DOMRect.fromRect({ x: 8, y: 40, width: 200, height: 32 })
	);
});

afterEach(() => {
	for (const disconnect of connected.splice(0)) disconnect();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe('automatic start', () => {
	it('shows a member three steps and an admin four, in sidebar order', async () => {
		const loaded = await freshDocument();
		const memberRun = setup(loaded);
		await settle(memberRun.admit, () => memberRun.tour.run?.phase === 'showing');
		expect(memberRun.tour.run?.steps.map((step) => step.anchor)).toEqual([
			'[data-testid="sidebar-nav-community-chat"]',
			'[data-testid="sidebar-nav-ai-chat"]',
			'#user-menu-trigger'
		]);
		expect(document.documentElement.dataset.tourAdmission).toBe('started');

		const again = await freshDocument();
		const admin = setup(again, {
			signals: { ...member, session: { userId: 'ada', role: 'admin', impersonated: false } }
		});
		admin.setIdentity({ userId: 'ada', role: 'admin', session: 's1' });
		await settle(admin.admit, () => admin.tour.run?.phase === 'showing');
		expect(admin.tour.run?.steps.map((step) => step.anchor)).toEqual([
			'[data-testid="sidebar-nav-community-chat"]',
			'[data-testid="sidebar-nav-ai-chat"]',
			'[data-tour="admin-panel"]',
			'#user-menu-trigger'
		]);
	});

	it.each([
		[
			'higher interruption',
			{ ...member, interruptions: [{ id: 'notice', want: 'show' }] },
			'skipped-notice'
		],
		[
			'higher interruption behind an undecided one',
			{
				...member,
				interruptions: [
					{ id: 'outage', want: 'pending' },
					{ id: 'notice', want: 'show' }
				]
			},
			'skipped-notice'
		],
		['collapsed sidebar', { ...member, sidebarCollapsed: true }, 'skipped-collapsed'],
		[
			'impersonation',
			{ ...member, session: { userId: 'ada', role: 'user', impersonated: true } },
			'skipped-impersonating'
		]
	] satisfies Array<[string, AdmissionSignals, string]>)(
		'skips for this document under a %s',
		async (_, signals, attribute) => {
			const { tour, admit, api } = setup(await freshDocument(), { signals });
			admit();
			await frames();
			admit();
			expect(document.documentElement.dataset.tourAdmission).toBe(attribute);
			expect(tour.run).toBeNull();
			expect(api.finish).not.toHaveBeenCalled();
		}
	);

	it('waits while a signal is unresolved', async () => {
		const { tour, admit } = setup(await freshDocument(), {
			signals: { ...member, interruptions: [{ id: 'notice', want: 'pending' }] }
		});
		admit();
		await frames();
		admit();
		expect(document.documentElement.dataset.tourAdmission).toBeUndefined();
		expect(tour.run).toBeNull();
	});

	it('skips when the server already holds an outcome or refuses the read', async () => {
		const loaded = await freshDocument();
		const done = setup(loaded);
		done.api.rows.set('ada', 'dismissed');
		await settle(done.admit, () => document.documentElement.dataset.tourAdmission !== undefined);
		expect(document.documentElement.dataset.tourAdmission).toBe('finished-before');
		expect(done.tour.run).toBeNull();

		delete document.documentElement.dataset.tourAdmission;
		const refused = setup(await freshDocument());
		refused.api.status.mockRejectedValue(new Error('Unauthenticated'));
		await settle(refused.admit, () => document.documentElement.dataset.tourAdmission !== undefined);
		expect(document.documentElement.dataset.tourAdmission).toBe('skipped-status');
	});

	it('skips when a key was pressed before a late status arrives', async () => {
		const { tour, admit, api } = setup(await freshDocument());
		let answer: (value: TourOutcome | null) => void = () => {};
		api.status.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		admit();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
		answer(null);
		await settle(admit, () => document.documentElement.dataset.tourAdmission !== undefined);
		expect(document.documentElement.dataset.tourAdmission).toBe('skipped-input');
		expect(tour.run).toBeNull();
	});

	it('cancels a waiting admission when the account changes and ignores the late status', async () => {
		const { tour, admit, api, setSignals, setIdentity } = setup(await freshDocument());
		let answerAda: (value: TourOutcome | null) => void = () => {};
		api.status.mockImplementation(
			(userId) =>
				new Promise((resolve) => {
					if (userId === 'ada') answerAda = resolve;
				})
		);
		admit();
		setSignals({ ...member, session: { userId: 'bea', role: 'user', impersonated: false } });
		setIdentity({ userId: 'bea', role: 'user', session: 's2' });
		tour.identityChanged('bea:s2');
		admit();
		answerAda(null);
		await frames();
		admit();
		await frames();
		expect(api.status.mock.calls.map(([userId]) => userId)).toEqual(['ada']);
		expect(tour.run).toBeNull();
		expect(document.documentElement.dataset.tourAdmission).toBe('skipped-cancelled');
	});

	it('skips when a pointer goes down while the anchors become ready', async () => {
		const anchors = document.querySelector('[data-slot="sidebar-inner"]')!;
		anchors.remove();
		const { tour, admit, bar } = setup(await freshDocument(), { mobile: true });
		await settle(admit, () => tour.run?.phase === 'preparing');
		expect(bar.setOpenMobile).toHaveBeenLastCalledWith(true);
		window.dispatchEvent(new PointerEvent('pointerdown'));
		document.body.append(anchors);
		await vi.waitFor(() => expect(tour.run).toBeNull());
		expect(document.documentElement.dataset.tourAdmission).toBe('skipped-input');
		expect(bar.setOpenMobile).toHaveBeenLastCalledWith(false);
	});

	it('aborts without a row when an anchor never appears', async () => {
		vi.useFakeTimers({ toFake: ['performance'] });
		document.querySelector('[data-tour="admin-panel"]')?.remove();
		const loaded = await freshDocument();
		const admin = setup(loaded, {
			signals: { ...member, session: { userId: 'ada', role: 'admin', impersonated: false } }
		});
		admin.setIdentity({ userId: 'ada', role: 'admin', session: 's1' });
		await settle(admin.admit, () => admin.tour.run?.phase === 'preparing');
		vi.advanceTimersByTime(2500);
		await vi.waitFor(() =>
			expect(document.documentElement.dataset.tourAdmission).toBe('skipped-anchors')
		);
		vi.useRealTimers();
		expect(admin.tour.run).toBeNull();
		expect(admin.api.finish).not.toHaveBeenCalled();
	});

	it('starts at most once per document, also after the shell remounts', async () => {
		const loaded = await freshDocument();
		const first = setup(loaded);
		await settle(first.admit, () => first.tour.run?.phase === 'showing');
		first.disconnect();
		const second = setup(loaded);
		second.admit();
		await frames();
		second.admit();
		expect(second.tour.run).toBeNull();
		expect(second.api.status).not.toHaveBeenCalled();
	});
});

async function showing(options: { mobile?: boolean; openMobile?: boolean } = {}) {
	const shell = setup(await freshDocument(), { mobile: options.mobile });
	if (options.openMobile) shell.bar.value.openMobile = true;
	await settle(shell.admit, () => shell.tour.run?.phase === 'showing');
	return shell;
}

describe('a running tour', () => {
	it('moves with Next and Back and completes on the last step', async () => {
		const { tour, api } = await showing();
		tour.next();
		tour.next();
		tour.back();
		expect(tour.run?.index).toBe(1);
		tour.next();
		tour.next();
		expect(tour.run).toBeNull();
		expect(api.finish).toHaveBeenCalledExactlyOnceWith('ada', 'completed');
	});

	it('records Skip as dismissed and returns focus to where it was', async () => {
		const origin = document.querySelector<HTMLElement>('[data-testid="sidebar-nav-ai-chat"]')!;
		origin.focus();
		const { tour, api } = await showing();
		document.body.querySelector<HTMLElement>('#user-menu-trigger')!.focus();
		tour.dismiss();
		await frames();
		expect(api.finish).toHaveBeenCalledExactlyOnceWith('ada', 'dismissed');
		expect(document.activeElement).toBe(origin);
	});

	it('falls back to the sidebar toggle when the origin is gone', async () => {
		const origin = document.querySelector<HTMLElement>('[data-testid="sidebar-nav-ai-chat"]')!;
		origin.focus();
		const { tour } = await showing();
		origin.remove();
		tour.next();
		tour.next();
		tour.next();
		await frames();
		expect(document.activeElement).toBe(document.querySelector('[data-sidebar="trigger"]'));
	});

	it('ends once on Escape in the Sheet it opened and closes that Sheet', async () => {
		const { tour, api, bar } = await showing({ mobile: true });
		const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
		tour.sheetContentProps.onEscapeKeydown?.(escape);
		tour.sheetContentProps.onEscapeKeydown?.(
			new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
		);
		expect(escape.defaultPrevented).toBe(true);
		expect(api.finish).toHaveBeenCalledExactlyOnceWith('ada', 'dismissed');
		expect(bar.value.openMobile).toBe(false);
		const autoFocus = new Event('focus', { cancelable: true });
		tour.sheetContentProps.onCloseAutoFocus?.(autoFocus);
		expect(autoFocus.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(document.querySelector('[data-sidebar="trigger"]'));
	});

	it('keeps a Sheet the user opened when Escape ends the tour', async () => {
		const { tour, bar } = await showing({ mobile: true, openMobile: true });
		tour.sheetContentProps.onEscapeKeydown?.(
			new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
		);
		await frames();
		expect(bar.value.openMobile).toBe(true);
		expect(document.activeElement).toBe(document.querySelector('#user-menu-trigger'));
	});

	it('ignores an outside interaction', async () => {
		const { tour, api } = await showing({ mobile: true });
		const outside = new PointerEvent('pointerdown', { cancelable: true });
		tour.sheetContentProps.onInteractOutside?.(outside);
		expect(outside.defaultPrevented).toBe(true);
		expect(tour.run?.phase).toBe('showing');
		expect(api.finish).not.toHaveBeenCalled();
	});

	it('dismisses on a pathname change and ignores a query-only navigation', async () => {
		const { tour, api } = await showing();
		tour.navigated(false);
		expect(tour.run?.phase).toBe('showing');
		tour.navigated(true);
		expect(tour.run).toBeNull();
		expect(api.finish).toHaveBeenCalledExactlyOnceWith('ada', 'dismissed');
	});

	it('leaves the run abandoned when the navigation reloads the document', async () => {
		const loaded = await freshDocument();
		const shell = setup(loaded);
		await settle(shell.admit, () => shell.tour.run?.phase === 'showing');
		loaded.reload.markDocumentReload();
		shell.tour.navigated(true);
		expect(shell.tour.run).toBeNull();
		expect(shell.api.finish).not.toHaveBeenCalled();
	});

	it('aborts without a finish when the session changes', async () => {
		const { tour, api } = await showing();
		tour.identityChanged('bea:s2');
		expect(tour.run).toBeNull();
		expect(api.finish).not.toHaveBeenCalled();
	});
});

describe('finishing and restarting', () => {
	it('shows the failure once and writes no outcome when the server rejects', async () => {
		const { tour, api } = await showing();
		api.finish.mockRejectedValue(new Error('rejected'));
		tour.dismiss();
		await vi.waitFor(() => expect(api.finishFailed).toHaveBeenCalledOnce());
		expect(api.finish).toHaveBeenCalledOnce();
		expect(api.rows.get('ada')).toEqual({ step: 'community-chat' });
	});

	it('reads a committed outcome on the next document when the response was lost', async () => {
		const first = await showing();
		first.api.finish.mockImplementation(async (userId, outcome) => {
			first.api.rows.set(userId, outcome);
			return await new Promise<void>(() => {});
		});
		first.tour.dismiss();

		delete document.documentElement.dataset.tourAdmission;
		const next = setup(await freshDocument());
		next.api.rows = first.api.rows;
		next.api.status.mockImplementation(async (userId) => first.api.rows.get(userId) ?? null);
		await settle(next.admit, () => document.documentElement.dataset.tourAdmission !== undefined);
		expect(document.documentElement.dataset.tourAdmission).toBe('finished-before');
		expect(next.tour.run).toBeNull();

		next.tour.requestStart()();
		await vi.waitFor(() => expect(next.tour.run?.phase).toBe('showing'));
		expect(next.tour.run?.trigger).toBe('menu');
	});

	it('ignores a restart while a finish is pending', async () => {
		const { tour, api } = await showing();
		api.finish.mockReturnValue(new Promise(() => {}));
		tour.dismiss();
		tour.requestStart()();
		await frames();
		await frames();
		expect(tour.run).toBeNull();
	});

	it('restarts a live run from step one without an outcome', async () => {
		const { tour, api } = await showing();
		tour.next();
		tour.requestStart()();
		await vi.waitFor(() => expect(tour.run?.trigger).toBe('menu'));
		await vi.waitFor(() => expect(tour.run?.phase).toBe('showing'));
		expect(tour.run?.index).toBe(0);
		expect(api.finish).not.toHaveBeenCalled();
	});
});

const marker = () => document.documentElement.dataset.tourAdmission;

function focusedCard() {
	const element = document.createElement('div');
	element.dataset.testid = 'tour-card';
	element.innerHTML = '<button>Next</button>';
	document.body.append(element);
	element.querySelector('button')!.focus();
	return element;
}

describe('focus when a run ends without the user', () => {
	it.each([
		['a Sheet the user opened', true],
		['a Sheet the tour opened', false]
	])('lets a navigation close %s without restoring focus', async (_, openMobile) => {
		const { tour } = await showing({ mobile: true, openMobile });
		const link = document.querySelector<HTMLElement>('[data-testid="sidebar-nav-ai-chat"]')!;
		link.focus();
		tour.navigated(true);
		const autoFocus = new Event('focus', { cancelable: true });
		tour.sheetContentProps.onCloseAutoFocus?.(autoFocus);
		expect(autoFocus.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(link);
	});

	it('closes the Sheet it opened without restoring focus when the session changes', async () => {
		const { tour, bar } = await showing({ mobile: true });
		tour.identityChanged('ada:s2');
		expect(bar.setOpenMobile).toHaveBeenLastCalledWith(false);
		const autoFocus = new Event('focus', { cancelable: true });
		tour.sheetContentProps.onCloseAutoFocus?.(autoFocus);
		expect(autoFocus.defaultPrevented).toBe(true);
	});

	it('keeps the next ordinary Sheet close after a resize ended the run', async () => {
		const { tour, bar } = await showing({ mobile: true });
		bar.value.isMobile = false;
		tour.lost();
		bar.value.isMobile = true;
		bar.value.openMobile = true;
		const autoFocus = new Event('focus', { cancelable: true });
		tour.sheetContentProps.onCloseAutoFocus?.(autoFocus);
		expect(autoFocus.defaultPrevented).toBe(false);
	});

	it.each([
		['desktop to phone', false, { isMobile: true }],
		['phone to desktop', true, { isMobile: false, openMobile: false }]
	])(
		'moves focus the card held to the sidebar toggle after a %s switch',
		async (_, mobile, after) => {
			const shell = await showing({ mobile });
			const element = focusedCard();
			shell.tour.cardFocus(true);
			element.remove();
			Object.assign(shell.bar.value, after);
			shell.tour.lost();
			await frames();
			expect(document.activeElement).toBe(document.querySelector('[data-sidebar="trigger"]'));
		}
	);

	it('leaves focus alone when the card did not hold it or the session ended the run', async () => {
		const away = await showing();
		away.tour.lost();
		await frames();
		expect(document.activeElement).toBe(document.body);

		const ended = await showing();
		const element = focusedCard();
		ended.tour.cardFocus(true);
		element.remove();
		ended.tour.identityChanged('ada:s2');
		await frames();
		expect(document.activeElement).toBe(document.body);
	});
});

describe('account and session changes', () => {
	it('drops a menu request when the user moves to another page before the menu closes', async () => {
		const { tour } = setup(await freshDocument());
		const start = tour.requestStart();
		tour.navigated(true);
		start();
		await frames();
		await frames();
		expect(tour.run).toBeNull();
	});

	it('drops a menu request when the account changes before the menu closes', async () => {
		const { tour, setIdentity } = setup(await freshDocument());
		const start = tour.requestStart();
		setIdentity({ userId: 'bea', role: 'user', session: 's2' });
		tour.identityChanged('bea:s2');
		start();
		await frames();
		await frames();
		expect(tour.run).toBeNull();
	});

	it('ends a live run without an outcome when the same account gets a new session', async () => {
		const { tour, api } = await showing();
		tour.identityChanged('ada:s2');
		expect(tour.run).toBeNull();
		expect(api.finish).not.toHaveBeenCalled();
	});

	it('releases a pending finish of the previous account and drops its failure', async () => {
		const { tour, api, setIdentity } = await showing();
		let reject: (error: Error) => void = () => {};
		api.finish.mockReturnValue(new Promise((_, fail) => (reject = fail)));
		tour.dismiss();
		setIdentity({ userId: 'bea', role: 'user', session: 's2' });
		tour.identityChanged('bea:s2');
		tour.requestStart()();
		await vi.waitFor(() => expect(tour.run?.phase).toBe('showing'));
		expect(tour.run?.userId).toBe('bea');
		reject(new Error('offline'));
		await frames();
		expect(api.finishFailed).not.toHaveBeenCalled();
	});
});

describe('a waiting admission', () => {
	it('is cancelled for the document when the user leaves the page', async () => {
		const loaded = await freshDocument();
		const left = setup(loaded);
		left.api.status.mockReturnValue(new Promise(() => {}));
		left.admit();
		left.tour.navigated(true);
		expect(marker()).toBe('skipped-cancelled');

		const again = setup(loaded);
		again.admit();
		await frames();
		again.admit();
		expect(again.api.status).not.toHaveBeenCalled();
		expect(again.tour.run).toBeNull();
	});

	it('is cancelled when the shell unmounts', async () => {
		const { admit, api, disconnect } = setup(await freshDocument());
		api.status.mockReturnValue(new Promise(() => {}));
		admit();
		disconnect();
		expect(marker()).toBe('skipped-cancelled');
	});

	it('skips on input while the status read never answers', async () => {
		const { admit, api } = setup(await freshDocument());
		api.status.mockReturnValue(new Promise(() => {}));
		admit();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
		expect(marker()).toBe('skipped-input');
	});
});

describe('Escape on a desktop', () => {
	const escape = () => new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });

	it('leaves an Escape that another handler consumed and keeps the run', async () => {
		const { tour, api } = await showing();
		const event = escape();
		event.preventDefault();
		tour.desktopEscape(event);
		expect(tour.run?.phase).toBe('showing');
		expect(api.finish).not.toHaveBeenCalled();
	});

	it('dismisses the run', async () => {
		const { tour, api } = await showing();
		const event = escape();
		tour.desktopEscape(event);
		expect(event.defaultPrevented).toBe(true);
		expect(api.finish).toHaveBeenCalledExactlyOnceWith('ada', 'dismissed');
	});
});

describe('giving way', () => {
	it('skips an undecided automatic start for this document', async () => {
		const { tour, admit, api } = setup(await freshDocument());
		api.status.mockReturnValue(new Promise(() => {}));
		admit();
		tour.giveWay();
		expect(document.documentElement.dataset.tourAdmission).toBe('skipped-status');
		expect(tour.run).toBeNull();
	});

	it('keeps an automatic start that waits for its anchors', async () => {
		document.body.replaceChildren();
		const { tour, admit } = setup(await freshDocument());
		await settle(admit, () => tour.run?.phase === 'preparing');
		tour.giveWay();
		expect(document.documentElement.dataset.tourAdmission).toBeUndefined();
		document.body.innerHTML = SHELL;
		await vi.waitFor(() => expect(tour.run?.phase).toBe('showing'));
	});
});

describe('finished hint', () => {
	it('remembers a finished tour for the next document before its status read', async () => {
		localStorage.clear();
		const first = setup(await freshDocument());
		first.api.rows.set('ada', 'dismissed');
		expect(first.tour.finishedBy('ada')).toBe(false);
		await settle(first.admit, () => document.documentElement.dataset.tourAdmission !== undefined);
		const next = setup(await freshDocument());
		expect(next.tour.finishedBy('ada')).toBe(true);
		expect(next.tour.finishedBy(undefined)).toBe(false);
		expect(next.tour.finishedBy('bob')).toBe(false);
	});

	it('forgets the hint when the server reports an unfinished tour', async () => {
		localStorage.clear();
		const first = setup(await freshDocument());
		first.api.rows.set('ada', 'completed');
		await settle(first.admit, () => first.tour.finishedBy('ada'));
		delete document.documentElement.dataset.tourAdmission;
		const next = setup(await freshDocument());
		next.api.rows.set('ada', { step: 'ai-chat' });
		await settle(next.admit, () => !next.tour.finishedBy('ada'));
	});
});

describe('resuming an abandoned run', () => {
	const stored = async (step: string, signals = member) => {
		const shell = setup(await freshDocument(), { signals });
		shell.api.rows.set('ada', { step });
		await settle(shell.admit, () => shell.tour.run?.phase === 'showing');
		return shell;
	};

	it('starts automatically at the step the user last saw', async () => {
		const { tour, api } = await stored('user-menu');
		expect(tour.step?.id).toBe('user-menu');
		tour.back();
		expect(tour.step?.id).toBe('ai-chat');
		expect(api.progress.mock.calls).toEqual([
			['ada', 'user-menu'],
			['ada', 'ai-chat']
		]);
	});

	it('starts at step one when the stored step is not in this user’s steps', async () => {
		const { tour } = await stored('admin-panel');
		expect(tour.step?.id).toBe('community-chat');
	});

	it('starts a menu restart at step one', async () => {
		const { tour } = await stored('ai-chat');
		tour.dismiss();
		await frames();
		tour.requestStart()();
		await vi.waitFor(() => expect(tour.run?.phase).toBe('showing'));
		expect(tour.run?.trigger).toBe('menu');
		expect(tour.step?.id).toBe('community-chat');
	});

	it('keeps the run and shows no failure when a step write fails', async () => {
		const { tour, api } = await showing();
		api.progress.mockRejectedValue(new Error('offline'));
		tour.next();
		await frames();
		expect(tour.step?.id).toBe('ai-chat');
		expect(api.finishFailed).not.toHaveBeenCalled();
		expect(api.rows.get('ada')).toEqual({ step: 'community-chat' });
	});
});
