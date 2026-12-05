// @vitest-environment jsdom
import { ConvexError } from 'convex/values';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VERSION_CHECK_INTERVAL_MS, checkVersionOnConvexServerErrors } from './deploy-version';

const serverError = () =>
	new Error(
		'[CONVEX Q(support/readState:unreadAdminReplyCount)] [Request ID: 1a2b3c] Server Error\n  Called by client'
	);

function rejectUnhandled(reason: unknown): void {
	window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
}

let detach: (() => void) | undefined;
afterEach(() => detach?.());

function watchErrors(start = 0) {
	let time = start;
	const check = vi.fn(async () => false);
	detach = checkVersionOnConvexServerErrors(window, check, () => time);
	return {
		check,
		advance: (ms: number) => {
			time += ms;
		}
	};
}

describe('checkVersionOnConvexServerErrors', () => {
	it('checks the version as soon as a Convex call fails unhandled', () => {
		const { check } = watchErrors();

		rejectUnhandled(serverError());

		expect(check).toHaveBeenCalledOnce();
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
