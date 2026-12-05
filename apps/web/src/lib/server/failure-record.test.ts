// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { logFailureRecord } from './failure-record';

// Made-up values a failure can carry: a session JWT, a password, an email
// address, a bearer token in a cause and a reset token in a frame's URL.
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.c2lnbmF0dXJlLXNlbnRpbmVs';
const PASSWORD = 'hunter2-password-sentinel';
const EMAIL = 'private-invitee@sentinel.example';
const BEARER = 'Bearer bearer-sentinel-4b1d';
const RESET_TOKEN = 'reset-token-sentinel-77aa';

let errorSpy: MockInstance;

function written(): string {
	return errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
}

beforeEach(() => {
	errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('logFailureRecord', () => {
	it('writes no secret and no personal data an error carries', () => {
		const error = new Error(`login failed for ${EMAIL} with ${PASSWORD} and token ${JWT}`, {
			cause: new Error(`upstream answered 401 to ${BEARER}`)
		});
		error.stack = [
			`Error: ${error.message}`,
			`    at signIn (https://app.example.com/_app/immutable/auth.js?token=${RESET_TOKEN}:12:7)`,
			'    at async handle (file:///app/build/server/index.js:40:3)',
			`    at ${JWT} (file:///app/build/server/grant.js:7:1)`
		].join('\n');

		logFailureRecord('error', 'server.request_failed', { route: '/api/auth/[...all]' }, error);

		const output = written();
		for (const secret of [JWT, PASSWORD, EMAIL, BEARER, RESET_TOKEN]) {
			expect(output).not.toContain(secret);
		}
		expect(JSON.parse(output)).toMatchObject({
			event: 'server.request_failed',
			route: '/api/auth/[...all]',
			error: {
				name: 'Error',
				message: '[redacted]',
				frames: [
					'signIn (https://app.example.com/_app/immutable/auth.js)',
					'async handle (build/server/index.js:40:3)',
					'[Filtered] (build/server/grant.js:7:1)'
				],
				cause: { name: 'Error', message: '[redacted]' }
			}
		});
	});

	it('reads frames only below a message that spans lines', () => {
		const error = new Error(
			[
				'query failed',
				`    at lookup (/srv/users/${EMAIL}/profile.js:1:1)`,
				`${RESET_TOKEN}@https://evil.example/x.js:1:1`
			].join('\n')
		);

		logFailureRecord('error', 'server.recovered_failure', { label: '[test] Lookup failed' }, error);

		const output = written();
		expect(output).not.toContain(EMAIL);
		expect(output).not.toContain(RESET_TOKEN);
		expect(JSON.parse(output).error.frames).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^lib\/server\/failure-record\.test\.ts:\d+:\d+$/)
			])
		);
	});

	it('writes no frames when the message changed after the stack was captured', () => {
		const error = new Error(
			['query failed', `    at lookup (/srv/users/${EMAIL}/profile.js:1:1)`].join('\n')
		);
		// Reading the stack fixes its text; the engine formats it on first access.
		expect(error.stack).toContain(EMAIL);
		const original = error.message;

		for (const changed of [`wrapped: ${original}`, '']) {
			error.message = changed;
			logFailureRecord(
				'error',
				'server.recovered_failure',
				{ label: '[test] Lookup failed' },
				error
			);
		}

		expect(written()).not.toContain(EMAIL);
		for (const [line] of errorSpy.mock.calls) {
			expect(JSON.parse(String(line)).error.frames).toEqual([]);
		}
	});

	it('keeps a source-mapped route frame', () => {
		const error = new Error('asset read failed');
		error.stack = [
			'Error: asset read failed',
			'    at GET (src/routes/[[lang]]/(app)/og-video.mp4/+server.ts:9:36)'
		].join('\n');

		logFailureRecord('error', 'server.request_failed', { route: '/og-video.mp4' }, error);

		expect(JSON.parse(written()).error.frames).toEqual([
			'GET ((app)/og-video.mp4/+server.ts:9:36)'
		]);
	});

	it('keeps the wording of an engine message', () => {
		const error = new TypeError("Cannot read properties of undefined (reading 'grant')");

		logFailureRecord('error', 'server.recovered_failure', { label: '[test] Lookup failed' }, error);

		expect(JSON.parse(written()).error.message).toBe(
			"Cannot read properties of undefined (reading '…')"
		);
	});
});
