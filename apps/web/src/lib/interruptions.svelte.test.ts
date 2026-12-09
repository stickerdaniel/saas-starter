import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type * as Svelte from 'svelte';
import type { Interruption, Want } from './interruptions.svelte.ts';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));

const { interruptions } = await import('./interruptions.svelte.ts');
const claim = interruptions(['tour', 'consent', 'passkey', 'survey']);
type Id = 'tour' | 'consent' | 'passkey' | 'survey';

const roots: Array<() => void> = [];

afterEach(() => {
	for (const release of roots.splice(0)) release();
});

function register(ids: Id[]) {
	const wants = $state<Partial<Record<Id, Want>>>({});
	const claims: Partial<Record<Id, Interruption<Id>>> = {};
	for (const id of ids) {
		wants[id] = 'none';
		roots.push(
			$effect.root(() => {
				claims[id] = claim(id, () => wants[id] ?? 'none');
			})
		);
	}
	flushSync();
	const showing = () => ids.filter((id) => claims[id]?.shows);
	return { wants, claims, showing };
}

const WANTS: Want[] = ['none', 'pending', 'show'];

describe('interruption claims', () => {
	it('shows at most one claim, the highest that wants to show behind no pending claim', () => {
		const { wants, showing } = register(['passkey', 'tour', 'survey', 'consent']);
		const order: Id[] = ['tour', 'consent', 'passkey', 'survey'];
		for (const consent of WANTS)
			for (const passkey of WANTS)
				for (const tour of WANTS)
					for (const survey of WANTS) {
						Object.assign(wants, { consent, passkey, tour, survey });
						const first = order.find((id) => wants[id] !== 'none');
						const expected = first && wants[first] === 'show' ? [first] : [];
						expect(showing(), JSON.stringify(wants)).toEqual(expected);
					}
	});

	it('lists the higher claims that still show or decide, highest first', () => {
		const { wants, claims } = register(['consent', 'passkey', 'tour']);
		Object.assign(wants, { tour: 'pending', consent: 'show', passkey: 'pending' });
		expect(claims.passkey?.ahead).toEqual([
			{ id: 'tour', want: 'pending' },
			{ id: 'consent', want: 'show' }
		]);
		wants.tour = 'none';
		expect(claims.passkey?.ahead).toEqual([{ id: 'consent', want: 'show' }]);
		expect(claims.tour?.ahead).toEqual([]);
	});

	it('reports whether a lower claim still shows or decides', () => {
		const { wants, claims } = register(['tour', 'consent', 'passkey']);
		Object.assign(wants, { tour: 'pending', consent: 'none', passkey: 'none' });
		expect(claims.tour?.behind).toBe(false);
		wants.passkey = 'pending';
		expect(claims.tour?.behind).toBe(true);
		expect(claims.passkey?.behind).toBe(false);
	});

	it('lets a lower claim show once the higher one is destroyed', () => {
		const passkey = register(['passkey']);
		const survey = register(['survey']);
		passkey.wants.passkey = 'show';
		survey.wants.survey = 'show';
		expect(survey.showing()).toEqual([]);
		roots.shift()?.();
		expect(survey.showing()).toEqual(['survey']);
	});
});
