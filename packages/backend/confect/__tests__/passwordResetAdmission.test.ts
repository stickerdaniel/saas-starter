// @vitest-environment node
/// <reference types="vite/client" />
import type { SendEmailOptions } from '@convex-dev/resend';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { convexTest } from 'convex-test';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { createAuth, createAuthOptions, issuePasswordReset } from '../authServer';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { resend } from '../emails/resend';
import { t as translate } from '../i18n/translations';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

const SITE_URL = 'https://reset-admission.test';
const KNOWN = 'known@example.test';
const UNKNOWN = 'unknown@example.test';
const REDIRECT = '/de/reset-password';
const HOUR = 60 * 60 * 1000;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

beforeEach(() => {
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'reset-admission-test-secret-value');
	vi.stubEnv('RESEND_API_KEY', 'configured-resend-key');
	vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

function admissionCtx(runAfter = vi.fn(async () => 'scheduled-job-id')) {
	return {
		runQuery: vi.fn(async () => null),
		runMutation: vi.fn(async () => null),
		runAction: vi.fn(async () => null),
		scheduler: { runAfter }
	};
}
type AdmissionCtx = ReturnType<typeof admissionCtx>;

function productionAuth(ctx: AdmissionCtx) {
	const options: BetterAuthOptions = createAuth(ctx as never).options;
	return betterAuth({
		...options,
		rateLimit: { ...options.rateLimit, enabled: options.rateLimit?.enabled ?? true },
		advanced: {
			...options.advanced,
			disableOriginCheck: options.advanced?.disableOriginCheck ?? false
		}
	});
}

let nextAddress = 0;
const clientAddress = () => `198.51.100.${++nextAddress}`;

async function requestReset(
	auth: { handler: (request: Request) => Promise<Response> },
	body: unknown,
	{ ip = clientAddress(), headers = {} }: { ip?: string; headers?: Record<string, string> } = {}
) {
	const response = await auth.handler(
		new Request(`${SITE_URL}/api/auth/request-password-reset`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers },
			body: JSON.stringify(body)
		})
	);
	return { status: response.status, headers: [...response.headers], body: await response.text() };
}

function storedModels(ctx: AdmissionCtx) {
	return [...ctx.runQuery.mock.calls, ...ctx.runMutation.mock.calls].map((call: unknown[]) => {
		const args = call[1] as { model?: string; input?: { model?: string } };
		return args.model ?? args.input?.model;
	});
}

function expectNoAccountWork(ctx: AdmissionCtx) {
	expect(storedModels(ctx).filter((model) => model !== 'oauthResource')).toEqual([]);
	expect(ctx.runAction).not.toHaveBeenCalled();
}

function scheduledCalls(ctx: AdmissionCtx) {
	return ctx.scheduler.runAfter.mock.calls.map((call: unknown[]) => {
		const [delay, reference, args] = call as [number, FunctionReference<'action'>, unknown];
		return [delay, getFunctionName(reference), args];
	});
}

describe('password reset admission', () => {
	it('answers a known and an unknown address alike after one accepted job', async () => {
		const known = admissionCtx();
		const unknown = admissionCtx();

		const knownResponse = await requestReset(productionAuth(known), {
			email: KNOWN,
			redirectTo: REDIRECT
		});
		const unknownResponse = await requestReset(productionAuth(unknown), {
			email: UNKNOWN,
			redirectTo: REDIRECT
		});

		const coreResponse = await betterAuth({
			...createAuthOptions(admissionCtx() as never),
			database: memoryAdapter({
				user: [],
				session: [],
				account: [],
				verification: [],
				oauthResource: []
			})
		}).api.requestPasswordReset({ body: { email: UNKNOWN } });

		expect(knownResponse).toEqual(unknownResponse);
		expect(knownResponse.status).toBe(200);
		expect(JSON.parse(knownResponse.body)).toEqual(coreResponse);
		expect(scheduledCalls(known)).toEqual([
			[0, 'auth:issuePasswordReset', { email: KNOWN, redirectTo: REDIRECT }]
		]);
		expect(scheduledCalls(unknown)).toEqual([
			[0, 'auth:issuePasswordReset', { email: UNKNOWN, redirectTo: REDIRECT }]
		]);
		expectNoAccountWork(known);
		expectNoAccountWork(unknown);
	});

	it('answers a rejected scheduling call alike for either address', async () => {
		const rejecting = () => vi.fn(async () => Promise.reject(new Error(`queue full for ${KNOWN}`)));
		const known = admissionCtx(rejecting());
		const unknown = admissionCtx(rejecting());

		const knownResponse = await requestReset(productionAuth(known), { email: KNOWN });
		const unknownResponse = await requestReset(productionAuth(unknown), { email: UNKNOWN });

		expect(knownResponse).toEqual(unknownResponse);
		expect(knownResponse.status).toBe(503);
		expect(knownResponse.body).not.toContain(KNOWN);
		expectNoAccountWork(known);
		expectNoAccountWork(unknown);
	});

	it('rejects invalid input and missing configuration before scheduling a job', async () => {
		const ctx = admissionCtx();
		const auth = productionAuth(ctx);

		expect((await requestReset(auth, { email: 'not-an-address' })).status).toBe(400);
		expect(
			(await requestReset(auth, { email: KNOWN, redirectTo: 'https://attacker.example/reset' }))
				.status
		).toBe(403);
		expect(
			(
				await requestReset(
					auth,
					{ email: KNOWN },
					{ headers: { cookie: 'session=present', origin: 'https://attacker.example' } }
				)
			).status
		).toBe(403);

		const withoutCallback = betterAuth({
			...auth.options,
			emailAndPassword: {
				...auth.options.emailAndPassword,
				enabled: true,
				sendResetPassword: undefined
			}
		});
		const disabled = await requestReset(withoutCallback, { email: KNOWN });
		expect(disabled.status).toBe(400);
		expect(JSON.parse(disabled.body)).toMatchObject({ code: 'RESET_PASSWORD_DISABLED' });

		vi.stubEnv('AUTH_EMAIL', 'malformed-sender');
		expect((await requestReset(auth, { email: KNOWN })).status).toBeGreaterThanOrEqual(400);

		expect(ctx.scheduler.runAfter).not.toHaveBeenCalled();
		expectNoAccountWork(ctx);
	});

	it('stops the fourth request in a minute from one client with 429 and no job', async () => {
		const ctx = admissionCtx();
		const auth = productionAuth(ctx);
		const ip = clientAddress();

		const statuses = [];
		for (const email of [KNOWN, UNKNOWN, KNOWN, UNKNOWN]) {
			statuses.push((await requestReset(auth, { email }, { ip })).status);
		}

		expect(statuses).toEqual([200, 200, 200, 429]);
		expect(ctx.scheduler.runAfter).toHaveBeenCalledTimes(3);
	});

	it('queues the job through the registered Convex route without touching auth data', async () => {
		vi.useFakeTimers();
		const t = harness();
		await createUser(t, KNOWN, 'credential');

		const request = (email: string) =>
			t.fetch('/api/auth/request-password-reset', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: SITE_URL },
				body: JSON.stringify({ email, redirectTo: REDIRECT })
			});
		const knownResponse = await request(KNOWN);
		const unknownResponse = await request(UNKNOWN);

		expect(knownResponse.status).toBe(200);
		expect(await knownResponse.json()).toEqual(await unknownResponse.json());
		expect(await pendingJobs(t)).toEqual([
			['auth:issuePasswordReset', { email: KNOWN, redirectTo: REDIRECT }],
			['auth:issuePasswordReset', { email: UNKNOWN, redirectTo: REDIRECT }]
		]);
		expect(await verifications(t)).toEqual([]);
	});
});

async function createUser(t: Harness, email: string, provider: 'credential' | 'google') {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: { name: 'Ada', email, emailVerified: true, createdAt: now, updatedAt: now }
		}
	})) as { _id: string };
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'account',
			data: {
				userId: user._id,
				providerId: provider,
				accountId: provider === 'credential' ? user._id : 'google-subject',
				...(provider === 'credential' && { password: 'stored-hash' }),
				createdAt: now,
				updatedAt: now
			}
		}
	});
	return user._id;
}

async function pendingJobs(t: Harness) {
	const jobs = await t.run(async (ctx) => ctx.db.system.query('_scheduled_functions').take(20));
	return jobs
		.filter((job) => job.state.kind === 'pending')
		.map((job) => [job.name, job.args[0]] as const);
}

async function verifications(t: Harness) {
	const result = await t.query(components.betterAuth.adapter.findMany, {
		model: 'verification',
		paginationOpts: { cursor: null, numItems: 10 }
	});
	return result.page as Array<{ identifier: string; value: string; expiresAt: number }>;
}

async function sentMail(t: Harness, args: unknown) {
	const sent: SendEmailOptions[] = [];
	vi.spyOn(resend, 'sendEmail').mockImplementation((async (
		_ctx: unknown,
		options: SendEmailOptions
	) => {
		sent.push(options);
		return 'email-id';
	}) as never);
	await t.mutation(internal.emails.send.sendResetPasswordEmail, args as never);
	const [mail] = sent;
	return {
		template: mail?.headers?.find((header) => header.name === 'X-Email-Template')?.value,
		subject: mail?.subject,
		text: mail?.text
	};
}

const mailWording = (kind: 'reset_password' | 'set_password') => ({
	subject: translate('en', `email.subject.${kind}`),
	text: expect.stringContaining(translate('en', `email.${kind}.body`))
});

describe('password reset issuance job', () => {
	beforeEach(() => vi.useFakeTimers());

	it('issues a single-use one-hour token and schedules the reset mail for a known address', async () => {
		const t = harness();
		const userId = await createUser(t, KNOWN, 'credential');

		await t.action(internal.auth.issuePasswordReset, { email: KNOWN, redirectTo: REDIRECT });

		const [verification, ...others] = await verifications(t);
		expect(others).toEqual([]);
		expect(verification?.value).toBe(userId);
		expect(verification?.expiresAt).toBe(Date.now() + HOUR);
		const token = verification!.identifier.replace('reset-password:', '');
		expect(await pendingJobs(t)).toEqual([
			[
				'emails/send:sendResetPasswordEmail',
				{
					email: KNOWN,
					resetUrl: `${SITE_URL}/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(REDIRECT)}`,
					userName: 'Ada',
					userId
				}
			]
		]);
		expect(await sentMail(t, (await pendingJobs(t))[0]![1])).toEqual({
			template: 'password-reset',
			...mailWording('reset_password')
		});

		const reset = (newPassword: string) =>
			t.run(async (ctx) => createAuth(ctx).api.resetPassword({ body: { token, newPassword } }));
		await expect(reset('First-Correct-Horse-9')).resolves.toEqual({ status: true });
		await expect(reset('Second-Correct-Horse-9')).rejects.toThrow();
	});

	it('asks an OAuth-only account to set a password', async () => {
		const t = harness();
		await createUser(t, KNOWN, 'google');

		await t.action(internal.auth.issuePasswordReset, { email: KNOWN });

		const [job] = await pendingJobs(t);
		expect(job?.[0]).toBe('emails/send:sendResetPasswordEmail');
		expect(await sentMail(t, job![1])).toEqual({
			template: 'password-set',
			...mailWording('set_password')
		});
	});

	it('writes and schedules nothing for an unknown address', async () => {
		const t = harness();
		await createUser(t, KNOWN, 'credential');

		await t.action(internal.auth.issuePasswordReset, { email: UNKNOWN, redirectTo: REDIRECT });

		expect(await verifications(t)).toEqual([]);
		expect(await pendingJobs(t)).toEqual([]);
	});

	it('reports a failed issuance with a fixed code and no address', async () => {
		const t = harness();
		await createUser(t, KNOWN, 'credential');
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubEnv('AUTH_EMAIL', 'malformed-sender');

		await t.action(internal.auth.issuePasswordReset, { email: KNOWN });

		expect(errors.mock.calls).toEqual([[{ code: 'password_reset_issuance_failed' }]]);
		expect(await verifications(t)).toEqual([]);
	});

	it('reports a failed resource seed without the raw error and still issues the token', async () => {
		const t = harness();
		await createUser(t, KNOWN, 'credential');
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const seedFailure = Object.assign(new Error(`resource lookup failed near ${KNOWN}`), {
			name: `LookupError ${KNOWN}`
		});

		await t.run(async (ctx) => {
			let failed = false;
			const runQuery = (reference: unknown, args: { model?: string }) => {
				if (failed || args.model !== 'oauthResource') {
					return ctx.runQuery(reference as never, args as never);
				}
				failed = true;
				return Promise.reject(seedFailure);
			};
			await issuePasswordReset({ ...ctx, runQuery } as never, { email: KNOWN });
		});

		expect(errors.mock.calls).toEqual([[{ code: 'password_reset_auth_log', level: 'error' }]]);
		expect(await verifications(t)).toHaveLength(1);
	});

	it('reports a failed mail scheduling with a fixed code and no address', async () => {
		const t = harness();
		await createUser(t, KNOWN, 'credential');
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

		await t.run(async (ctx) =>
			issuePasswordReset(
				{
					...ctx,
					scheduler: {
						...ctx.scheduler,
						runAfter: async () => Promise.reject(new Error(`scheduler down for ${KNOWN}`))
					}
				} as never,
				{ email: KNOWN }
			)
		);

		expect(errors.mock.calls).toEqual([[{ code: 'password_reset_mail_schedule_failed' }]]);
		expect(await verifications(t)).toHaveLength(1);
		expect(await pendingJobs(t)).toEqual([]);
	});
});
