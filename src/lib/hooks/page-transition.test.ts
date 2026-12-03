import type { OnNavigate } from '$app/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fadePageNavigation } from './page-transition';

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void };

function deferred(): Deferred {
	let resolve!: () => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<void>((fulfil, fail) => {
		resolve = () => fulfil();
		reject = fail;
	});
	return { promise, resolve, reject };
}

/**
 * A stand-in for `document.startViewTransition` with three independent
 * promises: all three follow the asynchronous update callback, and a skip
 * rejects `ready` first. The specification marks `finished`, and `ready` after
 * a failed update, as handled; the stand-in reports every rejection, so it is
 * stricter than a browser.
 */
function stubViewTransitions(): { skips: number } {
	const record = { skips: 0 };
	document.startViewTransition = ((update: () => Promise<void>) => {
		const promises = [deferred(), deferred(), deferred()] as const;
		const [updateCallbackDone, ready, finished] = promises;
		Promise.resolve()
			.then(update)
			.then(
				() => promises.forEach((settled) => settled.resolve()),
				(error: unknown) => promises.forEach((settled) => settled.reject(error))
			);
		return {
			updateCallbackDone: updateCallbackDone.promise,
			ready: ready.promise,
			finished: finished.promise,
			skipTransition: () => {
				record.skips += 1;
				ready.reject(new DOMException('Transition was skipped', 'AbortError'));
			}
		};
	}) as unknown as Document['startViewTransition'];
	return record;
}

function navigationTo(pathname: string, complete: Promise<void>): OnNavigate {
	return {
		from: { url: new URL('https://example.com/en') },
		to: { url: new URL(`https://example.com${pathname}`) },
		complete
	} as unknown as OnNavigate;
}

const checkpoint = () => new Promise<void>((resolve) => setImmediate(resolve));

let unhandled: unknown[] = [];
const captureUnhandled = (reason: unknown) => void unhandled.push(reason);

beforeEach(() => {
	unhandled = [];
	process.on('unhandledRejection', captureUnhandled);
	vi.useFakeTimers({ toFake: ['setTimeout'] });
	window.matchMedia = vi.fn().mockReturnValue({ matches: false });
});

afterEach(() => {
	process.off('unhandledRejection', captureUnhandled);
	vi.useRealTimers();
	delete (document as Partial<Document>).startViewTransition;
});

describe('fadePageNavigation', () => {
	it('lets a navigation that completes within 250 ms fade without a skip', async () => {
		const transitions = stubViewTransitions();
		const complete = deferred();

		await fadePageNavigation(navigationTo('/en/pricing', complete.promise));
		complete.resolve();
		await checkpoint();
		vi.advanceTimersByTime(250);
		await checkpoint();

		expect(transitions.skips).toBe(0);
		expect(unhandled).toEqual([]);
	});

	it('skips a slow navigation once and consumes the skipped transition', async () => {
		const transitions = stubViewTransitions();
		const complete = deferred();

		await fadePageNavigation(navigationTo('/en/pricing', complete.promise));
		vi.advanceTimersByTime(250);
		await checkpoint();
		complete.resolve();
		await checkpoint();

		expect(transitions.skips).toBe(1);
		expect(unhandled).toEqual([]);
	});

	it('consumes the transition of a navigation that a newer one aborts', async () => {
		stubViewTransitions();
		const complete = deferred();

		await fadePageNavigation(navigationTo('/en/pricing', complete.promise));
		complete.reject(new Error('navigation aborted'));
		await checkpoint();
		vi.advanceTimersByTime(250);
		await checkpoint();

		expect(unhandled).toEqual([]);
	});
});
