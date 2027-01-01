import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import { APIError } from 'better-auth/api';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { convexErrorData } from '../utils/convexErrorData';
import { ACCOUNT_CLOSED, isClosed } from './lifecycle';

const ClosureRejection = Schema.Struct({ code: Schema.Literal(ACCOUNT_CLOSED) });
const decodeClosureRejection = Schema.decodeUnknownOption(ClosureRejection);

const OAUTH_MODELS = new Set(['oauthConsent', 'oauthAccessToken', 'oauthRefreshToken']);

const asClosureError =
	(model: string) =>
	(error: unknown): never => {
		const closed = decodeClosureRejection(convexErrorData(error));
		if (Option.isNone(closed)) throw error;
		if (OAUTH_MODELS.has(model)) {
			throw new APIError('BAD_REQUEST', {
				error: 'invalid_grant',
				error_description: 'account closed'
			});
		}
		throw new APIError('FORBIDDEN', { code: 'ACCOUNT_CLOSED', message: 'This account is closed' });
	};

const OWNER_FIELDS: Record<string, readonly string[]> = {
	session: ['userId', 'impersonatedBy'],
	oauthAccessToken: ['userId'],
	oauthRefreshToken: ['userId']
};

type LifecycleUser = Parameters<typeof isClosed>[0];
type Row = Record<string, unknown>;
type Adapter = DBAdapter<BetterAuthOptions>;

/**
 * Better Auth's database adapter with the lifecycle boundary: reads of
 * `session`, `oauthAccessToken` and `oauthRefreshToken` drop every row that is
 * not live, and a trigger's `account_closed` refusal on create, update or
 * updateMany becomes an `APIError`; `mapCreateError` handles any other create
 * failure. Transactions hand the guarded adapter to their callback, because
 * the Convex adapter's transaction otherwise passes the unwrapped one. Every
 * other method passes through.
 */
export const lifecycleGuardedAdapter = (
	adapter: Adapter,
	mapCreateError: (error: unknown) => never
): Adapter => {
	const ownerOpen = async (userId: string, cache: Map<string, Promise<boolean>>) => {
		let open = cache.get(userId);
		if (!open) {
			open = adapter
				.findOne<LifecycleUser>({
					model: 'user',
					where: [{ field: 'id', value: userId }],
					select: ['id', 'closedAt']
				})
				.then((user) => user !== null && !isClosed(user));
			cache.set(userId, open);
		}
		return await open;
	};

	const isLive = async (
		model: string,
		row: Row,
		joinedUser: unknown,
		cache: Map<string, Promise<boolean>>
	) => {
		const userId = row.userId;
		if (userId === undefined || userId === null) return model !== 'session';
		if (typeof userId !== 'string') return false;
		const user =
			typeof joinedUser === 'object' && joinedUser !== null && !Array.isArray(joinedUser)
				? (joinedUser as LifecycleUser)
				: null;
		if (user ? isClosed(user) : !(await ownerOpen(userId, cache))) return false;
		const actor = row.impersonatedBy;
		return typeof actor !== 'string' || (await ownerOpen(actor, cache));
	};

	type Join = Record<string, unknown> | undefined;

	const joinsUser = (join: Join) => Boolean(join?.user);

	const widen = (owners: readonly string[], select: string[] | undefined, join: Join) => {
		const projected = select && (select.length > 0 || Object.values(join ?? {}).some(Boolean));
		if (!projected) return { select, added: [] as string[] };
		const kept = joinsUser(join) ? [...select, 'userId'] : select;
		const added = owners.filter((field) => !kept.includes(field));
		return { select: [...select, ...added], added };
	};

	const project = (row: Row, added: string[]) => {
		if (added.length === 0) return row;
		const copy = { ...row };
		for (const field of added) delete copy[field];
		return copy;
	};

	const guarded: Adapter = {
		...adapter,
		findOne: async <T>(input: Parameters<Adapter['findOne']>[0]) => {
			const owners = OWNER_FIELDS[input.model];
			if (!owners) return await adapter.findOne<T>(input);
			const { select, added } = widen(owners, input.select, input.join);
			const row = await adapter.findOne<Row>({ ...input, select });
			if (row === null) return null;
			const live = await isLive(
				input.model,
				row,
				joinsUser(input.join) ? row.user : undefined,
				new Map()
			);
			return live ? (project(row, added) as T) : null;
		},
		findMany: async <T>(input: Parameters<Adapter['findMany']>[0]) => {
			const owners = OWNER_FIELDS[input.model];
			if (!owners) return await adapter.findMany<T>(input);
			const { select, added } = widen(owners, input.select, input.join);
			const rows = await adapter.findMany<Row>({ ...input, select });
			const cache = new Map<string, Promise<boolean>>();
			const live = await Promise.all(
				rows.map((row) =>
					isLive(input.model, row, joinsUser(input.join) ? row.user : undefined, cache)
				)
			);
			return rows.filter((_, index) => live[index]).map((row) => project(row, added) as T);
		},
		create: async <T extends Record<string, unknown>, R = T>(
			input: Parameters<Adapter['create']>[0] & { data: Omit<T, 'id'> }
		) => await adapter.create<T, R>(input).catch(asClosureError(input.model)).catch(mapCreateError),
		update: async <T>(input: Parameters<Adapter['update']>[0]) =>
			await adapter.update<T>(input).catch(asClosureError(input.model)),
		updateMany: async (input: Parameters<Adapter['updateMany']>[0]) =>
			await adapter.updateMany(input).catch(asClosureError(input.model)),
		transaction: async (callback) => await adapter.transaction(() => callback(guarded))
	};
	return guarded;
};
