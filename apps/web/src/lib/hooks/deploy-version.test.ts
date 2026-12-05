// @vitest-environment jsdom
import { ConvexError } from 'convex/values';
import type { BaseConvexClient } from 'convex/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VERSION_CHECK_INTERVAL_MS, checkVersionOnConvexServerErrors } from './deploy-version';

type Transition = Parameters<Parameters<BaseConvexClient['addOnTransitionHandler']>[0]>[0];

const serverError = () =>
	new Error(
		'[CONVEX Q(support/readState:unreadAdminReplyCount)] [Request ID: 1a2b3c] Server Error\n  Called by client'
	);

function rejectUnhandled(reason: unknown): void {
	window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
}

let detach: (() => void) | undefined;
afterEach(() => detach?.());

function watchErrors() {
	let time = 0;
	const handlers = new Set<(transition: Transition) => void>();
	const convex: Pick<BaseConvexClient, 'addOnTransitionHandler'> = {
		addOnTransitionHandler: (handler) => {
			handlers.add(handler);
			return () => handlers.delete(handler);
		}
	};
	const check = vi.fn(async () => false);
	detach = checkVersionOnConvexServerErrors(window, convex, check, () => time);
	return {
		check,
		advance: (ms: number) => {
			time += ms;
		},
		failQuery: (errorData?: string) => {
			const transition = {
				queries: [
					{
						token: 'support/readState:unreadAdminReplyCount',
						modification: {
							kind: 'Updated',
							result: {
								success: false,
								errorMessage: '[Request ID: 1a2b3c] Server Error',
								errorData,
								logLines: []
							}
						}
					}
				],
				reflectedMutations: [],
				timestamp: 0
			} as unknown as Transition;
			for (const handler of handlers) handler(transition);
		}
	};
}

describe('checkVersionOnConvexServerErrors', () => {
	it('checks the version as soon as a Convex call fails unhandled', () => {
		const { check } = watchErrors();

		rejectUnhandled(serverError());

		expect(check).toHaveBeenCalledOnce();
	});

	it('checks the version when a subscribed query fails on the server', () => {
		const { check, failQuery } = watchErrors();

		failQuery();

		expect(check).toHaveBeenCalledOnce();
	});

	it('ignores a query refused with application data', () => {
		const { check, failQuery } = watchErrors();

		failQuery('not_found');

		expect(check).not.toHaveBeenCalled();
	});

	it('checks for an uncaught subscription error', () => {
		const { check } = watchErrors();

		window.dispatchEvent(new ErrorEvent('error', { error: serverError() }));

		expect(check).toHaveBeenCalledOnce();
	});

	it('checks at most once per interval', () => {
		const { check, advance } = watchErrors();

		rejectUnhandled(serverError());
		advance(VERSION_CHECK_INTERVAL_MS - 1);
		rejectUnhandled(serverError());
		expect(check).toHaveBeenCalledOnce();

		advance(1);
		rejectUnhandled(serverError());
		expect(check).toHaveBeenCalledTimes(2);
	});

	it('ignores application errors and failures outside Convex', () => {
		const { check } = watchErrors();
		const refusal = new ConvexError(serverError().message);

		rejectUnhandled(refusal);
		rejectUnhandled(new Error('Failed to fetch'));

		expect(check).not.toHaveBeenCalled();
	});
});
