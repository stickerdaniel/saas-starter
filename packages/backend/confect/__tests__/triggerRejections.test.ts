import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import { APIError } from 'better-auth/api';
import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';
import { lifecycleGuardedAdapter } from '../account/lifecycleAdapter';
import { asOAuthError } from '../oauth/grantErrors';

const nested = (data: { code: string }) =>
	new Error(
		[
			`Uncaught Error: Uncaught ConvexError: ${JSON.stringify(data)}`,
			'    at new ConvexError (../../../../node_modules/.bun/convex@1.52.0/node_modules/convex/src/values/errors.ts:12:2)',
			'    at async handler (../../../../node_modules/.bun/@convex-dev+better-auth@0.13.1/node_modules/@convex-dev/better-auth/src/client/create-api.ts:133:13)'
		].join('\n')
	);

const rejectingCreate = (error: unknown) =>
	lifecycleGuardedAdapter(
		{ create: () => Promise.reject(error) } as unknown as DBAdapter<BetterAuthOptions>,
		asOAuthError
	);

const createRejection = (model: string, error: unknown) =>
	rejectingCreate(error)
		.create({ model, data: {} })
		.then(
			() => undefined,
			(rejection: unknown) => rejection
		);

describe.each([
	['a ConvexError', (data: { code: string }) => new ConvexError(data)],
	['a ConvexError from a trigger, nested in a plain Error', nested]
])('a create that %s refuses', (_, refusal) => {
	it('answers a closed account with ACCOUNT_CLOSED', async () => {
		const rejection = await createRejection('session', refusal({ code: 'account_closed' }));
		expect(rejection).toBeInstanceOf(APIError);
		expect(rejection).toMatchObject({ status: 'FORBIDDEN', body: { code: 'ACCOUNT_CLOSED' } });
	});

	it('answers a refresh without a grant with invalid_grant', async () => {
		const rejection = await createRejection(
			'oauthRefreshToken',
			refusal({ code: 'oauth_refresh_without_grant' })
		);
		expect(rejection).toBeInstanceOf(APIError);
		expect(rejection).toMatchObject({ status: 'BAD_REQUEST', body: { error: 'invalid_grant' } });
	});
});

it('passes any other failure through', async () => {
	const failure = new Error('Uncaught Error: database unavailable');
	await expect(createRejection('session', failure)).resolves.toBe(failure);
});
