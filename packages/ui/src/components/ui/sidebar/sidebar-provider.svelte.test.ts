import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('svelte', async () =>
	(await import('../test-fixtures/svelte-client')).importSvelteClient()
);

import { Provider } from './index';

const DAY_MS = 24 * 60 * 60 * 1000;

let host: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.stubGlobal('matchMedia', (query: string) => ({
		matches: false,
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {}
	}));
});

afterEach(async () => {
	if (host) await unmount(host);
	host = undefined;
	document.cookie = 'sidebar_state=; path=/; max-age=0';
	document.body.replaceChildren();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it('keeps a collapsed sidebar collapsed for a user who returns 364 days later', () => {
	host = mount(Provider, { target: document.body, props: { afterNavigate: () => {} } });
	flushSync();

	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }));
	flushSync();
	expect(document.cookie).toContain('sidebar_state=false');

	vi.setSystemTime(Date.now() + 364 * DAY_MS);
	expect(document.cookie).toContain('sidebar_state=false');
});
