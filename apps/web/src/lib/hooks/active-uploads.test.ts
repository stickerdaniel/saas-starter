/**
 * Unit tests for the in-flight upload registry, the navigation predicate and
 * the app shell's deploy recovery that consults the registry.
 *
 * Two failure modes matter more than the happy path: a stale claim makes the
 * app prompt forever for an upload that finished, and a predicate that answers
 * "block" for ordinary navigation makes the app feel broken.
 */

import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import appTemplate from '../../app.html?raw';
import {
	ActiveUploads,
	deployReloadTarget,
	guardLinkClicksDuringNavigation,
	guardUnloadDuringNavigation,
	shouldBlockNavigation
} from './active-uploads.svelte.ts';

function nav(from: string | null, to: string | null) {
	return {
		from: from === null ? null : { url: new URL(from, 'https://example.test') },
		to: to === null ? null : { url: new URL(to, 'https://example.test') }
	};
}

describe('ActiveUploads', () => {
	it('survives a doubled claim and a doubled release', () => {
		const uploads = new ActiveUploads();
		const owner = {};

		uploads.claim(owner);
		uploads.claim(owner);
		expect(uploads.any).toBe(true);

		uploads.release(owner);
		uploads.release(owner);
		expect(uploads.any).toBe(false);
	});

	it('keeps reporting in flight while a second surface still uploads', () => {
		const uploads = new ActiveUploads();
		const pageChat = {};
		const supportChat = {};

		uploads.claim(pageChat);
		uploads.claim(supportChat);
		uploads.release(pageChat);

		expect(uploads.any).toBe(true);
		uploads.release(supportChat);
		expect(uploads.any).toBe(false);
	});

	it('releasing a surface that never claimed leaves the others alone', () => {
		const uploads = new ActiveUploads();
		const uploading = {};

		uploads.claim(uploading);
		uploads.release({});

		expect(uploads.any).toBe(true);
	});

	it('spends a suspension on the very next navigation', () => {
		const uploads = new ActiveUploads();

		uploads.suspendOnce();
		expect(uploads.consumeSuspension(nav('/en/app', '/en/pricing'))).toBe(true);
		expect(uploads.consumeSuspension(nav('/en/app', '/en/pricing'))).toBe(false);
	});

	it('keeps a suspension that arrives while a sign-out navigation is pending', async () => {
		const uploads = new ActiveUploads();
		const leaving = Promise.withResolvers<void>();

		const signedOut = uploads.exempt('/en', () => leaving.promise);
		uploads.suspendOnce();
		leaving.resolve();
		await signedOut;

		expect(uploads.consumeSuspension(nav('/en/app', '/en/pricing'))).toBe(true);
	});

	it('counts stopped in-app navigations so the UI can explain them', () => {
		const uploads = new ActiveUploads();

		expect(uploads.blockedCount).toBe(0);
		uploads.noteBlocked();
		uploads.noteBlocked();
		expect(uploads.blockedCount).toBe(2);
	});
});

describe('shouldBlockNavigation', () => {
	it('never blocks while nothing is uploading', () => {
		expect(shouldBlockNavigation(nav('/app/ai-chat', '/app/settings'), false)).toBe(false);
		expect(shouldBlockNavigation(nav('/app/ai-chat', null), false)).toBe(false);
	});

	it('blocks leaving the document, where `to` is absent', () => {
		// Reload, tab close and external links all arrive without a target.
		expect(shouldBlockNavigation(nav('/app/ai-chat', null), true)).toBe(true);
	});

	it('blocks moving to another page', () => {
		expect(shouldBlockNavigation(nav('/app/ai-chat', '/app/settings'), true)).toBe(true);
	});

	it('allows a search-param change on the same page', () => {
		// Opening the support panel and switching a chat thread both look like this.
		expect(shouldBlockNavigation(nav('/app/ai-chat?thread=a', '/app/ai-chat?thread=b'), true)).toBe(
			false
		);
	});

	it('blocks a same-page navigation that loads a new document', () => {
		// A `data-sveltekit-reload` link to this very page, for example.
		const reload = { ...nav('/app/ai-chat?thread=a', '/app/ai-chat?thread=b'), willUnload: true };
		expect(shouldBlockNavigation(reload, true)).toBe(true);
	});

	it('blocks a first navigation that has no origin', () => {
		expect(shouldBlockNavigation(nav(null, '/app/settings'), true)).toBe(true);
	});
});

describe('deployReloadTarget', () => {
	const target = nav('/app/ai-chat?thread=a', '/app/ai-chat?thread=b');

	it('reloads on the next navigation once a deploy is detected', () => {
		expect(deployReloadTarget(target, true, false)?.pathname).toBe('/app/ai-chat');
	});

	it('stays put while nothing has been deployed', () => {
		expect(deployReloadTarget(target, false, false)).toBeNull();
	});

	it('waits while a file is transferring', () => {
		// The navigation itself is allowed through, because a search-param change
		// keeps the document. Turning it into a full load would not, and SvelteKit
		// runs no callback during a navigation, so nothing would ask first.
		expect(shouldBlockNavigation(target, true)).toBe(false);
		expect(deployReloadTarget(target, true, true)).toBeNull();
	});

	it('leaves a departure alone, since the document is going anyway', () => {
		expect(deployReloadTarget({ ...nav('/app', null), willUnload: true }, true, false)).toBeNull();
	});
});

/**
 * The deploy-recovery script exactly as src/app.html ships it, run before any
 * app code like the browser does. jsdom cannot reload, so the stand-in
 * location records the request instead.
 */
function appShell(session = new Map<string, string>()) {
	const scripts = new DOMParser().parseFromString(appTemplate, 'text/html').scripts;
	const script = [...scripts]
		.map((element) => element.textContent)
		.find((body) => body.includes('vite:preloadError'));
	if (!script) throw new Error('src/app.html lost its deploy-recovery script');

	const window = new EventTarget() as EventTarget & Partial<Pick<Window, '__deployRecovery'>>;
	const reload = vi.fn();
	const pauses: number[] = [];
	const waiting: Array<() => void> = [];
	runInNewContext(script, {
		window,
		sessionStorage: {
			getItem: (key: string) => session.get(key) ?? null,
			setItem: (key: string, value: string) => session.set(key, value),
			removeItem: (key: string) => session.delete(key)
		},
		location: { reload },
		setTimeout: (callback: () => void, pause: number) => {
			pauses.push(pause);
			waiting.push(callback);
		}
	});

	return {
		recovery: window.__deployRecovery!,
		reload,
		pauses,
		endPause: () => waiting.splice(0).forEach((callback) => callback()),
		attempt: () => session.get('sk:preload-reloaded') ?? null,
		/** What Vite dispatches when a chunk import fails. */
		failImport() {
			const event = new Event('vite:preloadError', { cancelable: true });
			window.dispatchEvent(event);
			return event;
		},
		/** What the browser dispatches when nothing catches a rejected promise. */
		reject(reason: unknown) {
			window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
		}
	};
}

describe('deploy recovery after a failed chunk import', () => {
	it('keeps the page and its one reload while a file is in flight', () => {
		const shell = appShell();
		const uploads = new ActiveUploads();
		shell.recovery.hold(() => uploads.holdDeployReload());
		const upload = {};
		uploads.claim(upload);

		const failure = shell.failImport();
		// Vite hands the failed import to its caller only while nothing prevents this.
		expect(failure.defaultPrevented).toBe(false);
		expect(shell.reload).not.toHaveBeenCalled();
		expect(shell.attempt()).toBeNull();
		expect(uploads.heldReloadCount).toBe(1);

		// Finishing the upload alone leaves the page: a finished upload can still
		// hold unsaved work.
		uploads.release(upload);
		expect(shell.reload).not.toHaveBeenCalled();

		shell.failImport();
		expect(shell.reload).toHaveBeenCalledOnce();
		expect(shell.attempt()).toBe('1');

		// The stale shell itself must not loop.
		shell.failImport();
		expect(shell.reload).toHaveBeenCalledOnce();
	});

	it('reloads right away while nothing is in flight', () => {
		const shell = appShell();
		const uploads = new ActiveUploads();
		shell.recovery.hold(() => uploads.holdDeployReload());

		shell.failImport();
		expect(shell.reload).toHaveBeenCalledOnce();
		expect(uploads.heldReloadCount).toBe(0);
	});
});

describe('deploy recovery of a page that failed to start', () => {
	it.each([
		'Importing a module script failed.',
		'Failed to fetch dynamically imported module: https://example.test/_app/entry/start.js',
		'error loading dynamically imported module: https://example.test/_app/entry/start.js'
	])('reloads when the browser reports "%s"', (message) => {
		const shell = appShell();
		shell.reject(new TypeError(message));
		shell.endPause();
		expect(shell.reload).toHaveBeenCalledOnce();
	});

	it('reloads once per document with growing pauses and then gives up', () => {
		const session = new Map<string, string>();
		const documents = Array.from({ length: 7 }, () => {
			const shell = appShell(session);
			shell.failImport();
			shell.reject(new TypeError('Importing a module script failed.'));
			shell.endPause();
			return shell;
		});
		expect(documents.map((shell) => shell.reload.mock.calls.length)).toEqual([1, 1, 1, 1, 1, 0, 0]);
		const pauses = documents.flatMap((shell) => shell.pauses);
		expect(pauses[0]).toBe(0);
		expect(pauses).toEqual([...new Set(pauses)].sort((a, b) => a - b));
	});

	it('grants the full series again after the app has started', () => {
		const session = new Map<string, string>();
		for (let i = 0; i < 5; i++) appShell(session).failImport();
		appShell(session).recovery.hold(() => false);

		const later = appShell(session);
		later.failImport();
		later.endPause();
		expect(later.reload).toHaveBeenCalledOnce();
	});

	it('reloads once for a file that stays missing while the app still starts', () => {
		const session = new Map<string, string>();
		const reloads = Array.from({ length: 8 }, () => {
			const shell = appShell(session);
			shell.failImport();
			if (shell.pauses[0] === 0) shell.endPause();
			shell.recovery.hold(() => false);
			shell.endPause();
			return shell.reload.mock.calls.length;
		});
		expect(reloads).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
	});

	it('leaves the page alone for any other rejection and once the app runs', () => {
		const shell = appShell();
		shell.reject(new Error('The analytics host is blocked'));
		shell.reject(undefined);
		shell.recovery.hold(() => false);
		shell.reject(new TypeError('Importing a module script failed.'));
		shell.endPause();
		expect(shell.reload).not.toHaveBeenCalled();
	});
});

describe('guardLinkClicksDuringNavigation', () => {
	const settings = new URL('/en/app/settings', location.origin);
	let navigating = true;
	let uploads: ActiveUploads;
	let stop: () => void;

	function guard() {
		stop = guardLinkClicksDuringNavigation(document, {
			navigating: () => navigating,
			currentUrl: () => settings,
			uploads
		});
	}

	beforeEach(() => {
		navigating = true;
		uploads = new ActiveUploads();
		uploads.claim({});
		guard();
	});

	afterEach(() => {
		stop();
		document.body.replaceChildren();
	});

	/**
	 * Clicks `target` inside `root`, which stands in for the app root where
	 * SvelteKit's router and Svelte's delegated handlers listen. `followed` is the
	 * router's answer: it skips a prevented click. `reached` is an app handler that
	 * acts on every click it receives, as a link whose own handler calls `goto` does.
	 */
	function dispatchIn(root: HTMLElement, target: Element, init: MouseEventInit = {}) {
		let followed = false;
		let reached = false;
		root.addEventListener('click', (event) => {
			reached = true;
			if (event.defaultPrevented) return;
			followed = true;
			// The router takes the navigation over; this also keeps jsdom from trying it.
			event.preventDefault();
		});
		const cancelled = !target.dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, ...init })
		);
		return { followed, reached, cancelled };
	}

	/** A stopped click reaches no app handler, and the browser does not follow it either. */
	const stopped = { followed: false, reached: false, cancelled: true };

	function appRoot() {
		const root = document.createElement('div');
		document.body.append(root);
		return root;
	}

	function link(href: string, attrs: Record<string, string> = {}) {
		const anchor = document.createElement('a');
		anchor.href = href;
		for (const [name, value] of Object.entries(attrs)) anchor.setAttribute(name, value);
		return anchor;
	}

	/** Clicks a plain link, or one placed inside a shadow root. */
	function click(
		href: string,
		init: MouseEventInit = {},
		attrs: Record<string, string> = {},
		inShadow = false
	) {
		const root = appRoot();
		const anchor = link(href, attrs);
		if (inShadow) {
			const host = document.createElement('div');
			root.append(host);
			host.attachShadow({ mode: 'open' }).append(anchor);
		} else {
			root.append(anchor);
		}
		return dispatchIn(root, anchor, init);
	}

	it('stops a link off the page while a navigation is under way and a file is going out', () => {
		expect(click('/en/app')).toEqual(stopped);
		expect(uploads.blockedCount).toBe(1);
	});

	it('stops a link to another origin, which unloads the document', () => {
		expect(click('https://elsewhere.test/en/app/settings')).toEqual(stopped);
	});

	it('stops a link inside a shadow root', () => {
		expect(click('/en/app', {}, {}, true)).toEqual(stopped);
	});

	it('stops a link that wraps a shadow host, clicked inside its shadow root', () => {
		const root = appRoot();
		const anchor = link('/en/app');
		const host = document.createElement('span');
		const label = document.createElement('span');
		host.attachShadow({ mode: 'open' }).append(label);
		anchor.append(host);
		root.append(anchor);
		expect(dispatchIn(root, label)).toEqual(stopped);
	});

	it('stops a shadow-root link whose slotted label is clicked', () => {
		const root = appRoot();
		const host = document.createElement('div');
		const slotted = document.createElement('span');
		host.append(slotted);
		const anchor = link('/en/app');
		anchor.append(document.createElement('slot'));
		host.attachShadow({ mode: 'open' }).append(anchor);
		root.append(host);
		expect(dispatchIn(root, slotted)).toEqual(stopped);
	});

	it('stops a download link to another origin, which the browser follows', () => {
		expect(click('https://elsewhere.test/report.pdf', {}, { download: '' })).toEqual(stopped);
	});

	it('leaves the click to beforeNavigate when no navigation is under way', () => {
		navigating = false;
		expect(click('/en/app')).toEqual({ followed: true, reached: true, cancelled: true });
		expect(uploads.blockedCount).toBe(0);
	});

	it('lets a link through once nothing is going out', () => {
		stop();
		uploads = new ActiveUploads();
		guard();
		expect(click('/en/app').followed).toBe(true);
	});

	it('lets a same-page link through, which keeps the document', () => {
		expect(click('/en/app/settings?tab=avatar').followed).toBe(true);
	});

	it('stops a same-page link that SvelteKit hands to the browser, which loads a new document', () => {
		expect(click('/en/app/settings?tab=avatar', {}, { rel: 'external' })).toEqual(stopped);
		expect(click('/en/app/settings?tab=avatar', {}, { target: '_self' })).toEqual(stopped);
		expect(click('/en/app/settings?tab=avatar', {}, { 'data-sveltekit-reload': '' })).toEqual(
			stopped
		);
	});

	it('reads data-sveltekit-reload from the nearest ancestor that sets it', () => {
		const section = document.createElement('section');
		section.setAttribute('data-sveltekit-reload', '');
		document.body.append(section);

		const reloading = document.createElement('div');
		reloading.append(link('/en/app/settings?tab=avatar'));
		section.append(reloading);
		expect(dispatchIn(reloading, reloading.firstElementChild!)).toEqual(stopped);

		const optedOut = document.createElement('div');
		optedOut.append(link('/en/app/settings?tab=avatar', { 'data-sveltekit-reload': 'false' }));
		section.append(optedOut);
		expect(dispatchIn(optedOut, optedOut.firstElementChild!).followed).toBe(true);
	});

	it('lets a reload link through that only adds a hash, which scrolls', () => {
		expect(click('/en/app/settings#avatar', {}, { 'data-sveltekit-reload': '' }).followed).toBe(
			true
		);
	});

	it('leaves new-tab, modified and same-origin download clicks to the browser', () => {
		expect(click('/en/app', {}, { target: '_blank' }).followed).toBe(true);
		expect(click('/en/app', { metaKey: true }).followed).toBe(true);
		expect(click('/en/app/export.csv', {}, { download: '' }).followed).toBe(true);
		expect(uploads.blockedCount).toBe(0);
	});
});

describe('guardUnloadDuringNavigation', () => {
	let navigating: boolean;
	let uploads: ActiveUploads;
	let stop: () => void;

	const asksBeforeUnload = () =>
		!window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

	beforeEach(() => {
		navigating = true;
		uploads = new ActiveUploads();
		stop = guardUnloadDuringNavigation(window, { navigating: () => navigating, uploads });
	});

	afterEach(() => stop());

	it('asks while a file is transferring during a navigation', () => {
		const file = {};
		expect(asksBeforeUnload()).toBe(false);
		uploads.claim(file);
		expect(asksBeforeUnload()).toBe(true);
		uploads.release(file);
		expect(asksBeforeUnload()).toBe(false);
	});

	it('leaves the question to the root layout outside a navigation', () => {
		uploads.claim({});
		uploads.suspendOnce();
		navigating = false;
		expect(asksBeforeUnload()).toBe(false);
		expect(uploads.consumeSuspension({ from: null, to: null })).toBe(true);
	});

	it('lets one page load that the app starts go without a question', () => {
		uploads.claim({});
		uploads.suspendOnce();
		expect(asksBeforeUnload()).toBe(false);
		expect(asksBeforeUnload()).toBe(true);
	});
});
