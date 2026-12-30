import { afterEach, describe, expect, it, vi } from 'vitest';
import { readable } from 'svelte/store';

const browser = vi.hoisted(() => ({
	cookie: null as string | null,
	pageLoadSession: null as string | null,
	signIns: 0,
	notified: 0
}));

vi.mock('#lib/auth-client.js', () => {
	return {
		authClient: {
			useSession: () => readable({ isPending: false, data: browser.pageLoadSession }),
			getSession: async () => ({ data: browser.cookie && { user: { id: browser.cookie } } }),
			signIn: {
				anonymous: async () => {
					browser.signIns++;
					await new Promise((resolve) => setTimeout(resolve, 5));
					browser.cookie = `visitor_${browser.signIns}`;
					return { error: null };
				}
			},
			$store: { notify: () => browser.notified++ }
		}
	};
});

function webLocks() {
	const queues = new Map<string, Promise<unknown>>();
	return {
		request: <T>(name: string, task: () => Promise<T>) => {
			const run = (queues.get(name) ?? Promise.resolve()).then(task);
			queues.set(
				name,
				run.catch(() => undefined)
			);
			return run;
		}
	};
}

async function openTab() {
	vi.resetModules();
	browser.pageLoadSession = browser.cookie;
	return import('./visitor-session.ts');
}

afterEach(() => {
	vi.unstubAllGlobals();
	Object.assign(browser, { cookie: null, pageLoadSession: null, signIns: 0, notified: 0 });
});

describe('ensureSession', () => {
	it('issues one visitor session for two tabs that open without one', async () => {
		vi.stubGlobal('navigator', { locks: webLocks() });
		const first = await openTab();
		const second = await openTab();

		await expect(Promise.all([first.ensureSession(), second.ensureSession()])).resolves.toEqual([
			null,
			'visitor_1'
		]);

		expect(browser.signIns).toBe(1);
		expect(browser.cookie).toBe('visitor_1');
		expect(browser.notified).toBe(1);
	});

	it('issues a new visitor session for an open tab whose visitor is gone', async () => {
		browser.cookie = 'visitor_before';
		const tab = await openTab();
		browser.cookie = null;

		await tab.ensureSession();

		expect(browser.cookie).toBe('visitor_1');
	});
});
