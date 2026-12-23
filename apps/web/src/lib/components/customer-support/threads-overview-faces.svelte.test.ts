import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as ConvexSvelte from 'convex-svelte';
import type { ConvexClient } from 'convex/browser';
import en from '@repo/product-config/src/i18n/en.json';

type Admin = { name?: string; image: string | null };

const backend = vi.hoisted(() => ({ admins: [] as Admin[] }));

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: { data: { lang: 'en' } } }));
vi.mock('convex-svelte', async (importOriginal) => ({
	...(await importOriginal<typeof ConvexSvelte>()),
	usePaginatedQuery: () => ({
		results: [],
		status: 'Exhausted',
		isLoading: false,
		error: undefined,
		loadMore() {}
	}),
	useQuery: () => ({ data: backend.admins, isLoading: false })
}));

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import ThreadsOverview from './threads-overview.svelte';
import { SupportContext } from './support-context.svelte.ts';

const ada: Admin = { name: 'Ada Example', image: 'https://example.com/ada.webp' };
const alan: Admin = { name: 'Alan Sample', image: 'https://example.com/alan.webp' };
const edsger: Admin = { name: 'Edsger Specimen', image: 'https://example.com/edsger.webp' };
const grace: Admin = { name: 'Grace Sample', image: null };
const withoutPhoto: Admin[] = [
	grace,
	{ name: 'Barbara Example', image: null },
	{ name: 'Donald Specimen', image: null }
];
const teamMember = en.support.avatar.team_member;

let component: ReturnType<typeof mount> | undefined;

function greeting(admins: Admin[]) {
	backend.admins = admins;
	const support = new SupportContext(() => false);
	support.conversation.setUserId(null);
	component = mount(ChatTestProvider<Record<string, never>>, {
		target: document.body,
		props: {
			client: {} as ConvexClient,
			content: ThreadsOverview,
			supportThread: support,
			contentProps: {}
		}
	});
	flushSync();
	return {
		bot: document.querySelector('svg.lucide-bot') !== null,
		faces: [...document.querySelectorAll('img')]
			.map(({ alt, src }) => ({ name: alt, image: src }))
			.sort((a, b) => a.name.localeCompare(b.name))
	};
}

beforeEach(() => {
	vi.stubGlobal('matchMedia', () => ({
		matches: false,
		addEventListener() {},
		removeEventListener() {}
	}));
});

afterEach(async () => {
	vi.unstubAllGlobals();
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

describe('threads overview faces', () => {
	it('shows only the bot and the admin with a photo', () => {
		expect(greeting([grace, ada])).toEqual({ bot: true, faces: [ada] });
	});

	it.each([
		['three admins without a photo', withoutPhoto],
		['no admin', []]
	])('shows the bot and unnamed stock photos for %s', (_, admins) => {
		const { bot, faces } = greeting(admins);

		expect(bot).toBe(true);
		expect(faces.map(({ name }) => name)).toEqual([teamMember, teamMember]);
	});

	it('gives every slot to three admins with a photo', () => {
		expect(greeting([edsger, ada, alan])).toEqual({ bot: false, faces: [ada, alan, edsger] });
	});
});
