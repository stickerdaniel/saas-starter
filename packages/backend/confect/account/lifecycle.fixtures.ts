/// <reference types="vite/client" />
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { convexTest } from 'convex-test';
import { expect, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

export const SITE_URL = 'https://closure.test';
export const CONVEX_SITE_URL = 'https://closure-backend.test';
export const RESOURCE = `${CONVEX_SITE_URL}/mcp`;
export const PASSWORD = 'Closure-Correct-Horse-9';
export const HOUR = 60 * 60 * 1000;

export const harness = ({
	modules = {},
	...options
}: { transactionLimits?: boolean; modules?: typeof convexModules } = {}) => {
	const t = convexTest({ schema, modules: { ...convexModules, ...modules }, ...options });
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
export type Harness = ReturnType<typeof harness>;

export const stubAuthEnv = () => {
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('CONVEX_SITE_URL', CONVEX_SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'closure-test-secret-closure-test-secret');
};

let users = 0;

export async function createUser(
	t: Harness,
	options: {
		email?: string;
		password?: string;
		emailVerified?: boolean;
		role?: string;
		isAnonymous?: boolean;
		image?: string;
	} = {}
) {
	const now = Date.now();
	const email = options.email ?? `user-${++users}@closure.test`;
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name: 'Ada',
				email,
				emailVerified: options.emailVerified ?? true,
				role: options.role ?? 'user',
				...(options.isAnonymous ? { isAnonymous: true } : {}),
				...(options.image ? { image: options.image } : {}),
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	if (options.password !== undefined) {
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'account',
				data: {
					userId: user._id,
					providerId: 'credential',
					accountId: user._id,
					password: await hashPassword(options.password),
					createdAt: now,
					updatedAt: now
				}
			}
		});
	}
	return { id: user._id, email };
}

export async function createSession(
	t: Harness,
	userId: string,
	options: { impersonatedBy?: string; token?: string; activeOrganizationId?: string } = {}
) {
	const now = Date.now();
	const token = options.token ?? crypto.randomUUID();
	const session = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId,
				token,
				expiresAt: now + 24 * HOUR,
				createdAt: now,
				updatedAt: now,
				...(options.impersonatedBy ? { impersonatedBy: options.impersonatedBy } : {}),
				...(options.activeOrganizationId
					? { activeOrganizationId: options.activeOrganizationId }
					: {})
			}
		}
	})) as { _id: string };
	return { id: session._id, token };
}

/** Closes an account the way the closing mutation does: a raw write without triggers. */
export const closeAccount = (t: Harness, userId: string, closedAt = Date.now()) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: userId }],
			update: { closedAt }
		}
	});

type RawModel =
	| 'session'
	| 'account'
	| 'passkey'
	| 'oauthConsent'
	| 'oauthAccessToken'
	| 'oauthRefreshToken'
	| 'oauthClient'
	| 'oauthResource'
	| 'user'
	| 'verification';

export const rawRows = async (t: Harness, model: RawModel, field: string, value: string) =>
	(
		await t.query(components.betterAuth.adapter.findMany, {
			model,
			where: [{ field, operator: 'eq', value }],
			paginationOpts: { cursor: null, numItems: 100 }
		})
	).page as Array<Record<string, unknown> & { _id: string }>;

export const rawInsert = async (t: Harness, model: RawModel, data: Record<string, unknown>) =>
	(
		(await t.mutation(components.betterAuth.adapter.create, {
			input: { model, data } as never
		})) as { _id: string }
	)._id;

export const ACCOUNT_CLOSED = {
	status: 'FORBIDDEN',
	body: expect.objectContaining({ code: 'ACCOUNT_CLOSED' })
};

export const GRANT_CLOSED = {
	status: 'BAD_REQUEST',
	body: { error: 'invalid_grant', error_description: 'account closed' }
};

type Cbor = number | string | Uint8Array | Map<number, Cbor> | { [key: string]: Cbor };

const cborHead = (major: number, length: number): number[] => {
	if (length < 24) return [(major << 5) | length];
	if (length < 0x100) return [(major << 5) | 24, length];
	if (length < 0x10000) return [(major << 5) | 25, length >> 8, length & 0xff];
	return [
		(major << 5) | 26,
		(length >>> 24) & 0xff,
		(length >> 16) & 0xff,
		(length >> 8) & 0xff,
		length & 0xff
	];
};

const cbor = (value: Cbor): number[] => {
	if (typeof value === 'number') return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
	if (typeof value === 'string') {
		const bytes = new TextEncoder().encode(value);
		return [...cborHead(3, bytes.length), ...bytes];
	}
	if (value instanceof Uint8Array) return [...cborHead(2, value.length), ...value];
	const entries: Array<[Cbor, Cbor]> = value instanceof Map ? [...value] : Object.entries(value);
	return [
		...cborHead(5, entries.length),
		...entries.flatMap(([key, item]) => [...cbor(key), ...cbor(item)])
	];
};

const sha256 = (data: Uint8Array) => new Uint8Array(createHash('sha256').update(data).digest());
const b64url = (data: Uint8Array) => Buffer.from(data).toString('base64url');
const uint32 = (value: number) => [
	(value >>> 24) & 0xff,
	(value >> 16) & 0xff,
	(value >> 8) & 0xff,
	value & 0xff
];

/**
 * A platform authenticator with one ES256 credential and `none` attestation,
 * built to the WebAuthn Level 2 byte layout that `@simplewebauthn/server`
 * verifies: authenticator data, COSE key, CBOR attestation object.
 */
export function virtualAuthenticator(origin = SITE_URL) {
	const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const jwk = publicKey.export({ format: 'jwk' });
	const coseKey = new Uint8Array(
		cbor(
			new Map<number, Cbor>([
				[1, 2],
				[3, -7],
				[-1, 1],
				[-2, new Uint8Array(Buffer.from(jwk.x ?? '', 'base64url'))],
				[-3, new Uint8Array(Buffer.from(jwk.y ?? '', 'base64url'))]
			])
		)
	);
	const credentialId = new Uint8Array(randomBytes(16));
	const rpIdHash = sha256(new TextEncoder().encode(new URL(origin).hostname));
	let signCount = 0;
	const clientData = (type: string, challenge: string) =>
		new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

	return {
		credentialId: b64url(credentialId),
		/** The row the passkey plugin stores for this credential. */
		storedPasskey: (userId: string) => ({
			userId,
			credentialID: b64url(credentialId),
			publicKey: Buffer.from(coseKey).toString('base64'),
			counter: 0,
			deviceType: 'singleDevice',
			backedUp: false,
			transports: 'internal'
		}),
		register: (challenge: string) => {
			const authData = new Uint8Array([
				...rpIdHash,
				0x45,
				...uint32(0),
				...new Uint8Array(16),
				credentialId.length >> 8,
				credentialId.length & 0xff,
				...credentialId,
				...coseKey
			]);
			const attestationObject = new Uint8Array(cbor({ fmt: 'none', attStmt: {}, authData }));
			return {
				id: b64url(credentialId),
				rawId: b64url(credentialId),
				type: 'public-key',
				response: {
					clientDataJSON: b64url(clientData('webauthn.create', challenge)),
					attestationObject: b64url(attestationObject),
					transports: ['internal']
				},
				clientExtensionResults: {}
			};
		},
		authenticate: (challenge: string) => {
			const authData = new Uint8Array([...rpIdHash, 0x05, ...uint32(++signCount)]);
			const clientDataJSON = clientData('webauthn.get', challenge);
			const signature = sign(
				'sha256',
				Buffer.concat([authData, sha256(clientDataJSON)]),
				privateKey
			);
			return {
				id: b64url(credentialId),
				rawId: b64url(credentialId),
				type: 'public-key',
				response: {
					clientDataJSON: b64url(clientDataJSON),
					authenticatorData: b64url(authData),
					signature: b64url(new Uint8Array(signature))
				},
				clientExtensionResults: {}
			};
		}
	};
}
