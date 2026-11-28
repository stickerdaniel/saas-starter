import { type QueryCtx } from '../../convex/_generated/server';
import { components } from '../../convex/_generated/api';
import type { AdminUserData, BetterAuthUser } from './types';
import type { ListUsersArgsSchema, UserCountArgsSchema, UsersLastPageArgsSchema } from './schemas';
import { parseBetterAuthUsers } from './types';
import { getCounters } from './counters';
import { resolveOffsetLastPage, sliceOffsetPage } from './pagination';
import {
	accountUsersWhere,
	applyUserSearch,
	fetchAllUsersWithFilters,
	DEFAULT_USER_SORT,
	type AdapterWhereCondition,
	type AdapterFindManyResult
} from './userSearch';

type ProviderFilter = 'credential' | 'google' | 'github' | 'passkey';

function addAndCondition(
	where: AdapterWhereCondition[],
	condition: Omit<AdapterWhereCondition, 'connector'>
) {
	where.push({
		...condition,
		connector: where.length > 0 ? 'AND' : undefined
	});
}

type UserRoleFilter = 'admin' | 'user';

function buildUserWhereConditions(args: {
	roleFilter?: UserRoleFilter;
	statusFilter?: 'verified' | 'unverified' | 'banned';
}) {
	const whereConditions: AdapterWhereCondition[] = [];

	// Role filter
	if (args.roleFilter) {
		addAndCondition(whereConditions, {
			field: 'role',
			operator: 'eq',
			value: args.roleFilter
		});
	}

	// Status filter
	if (args.statusFilter === 'banned') {
		addAndCondition(whereConditions, {
			field: 'banned',
			operator: 'eq',
			value: true
		});
	} else if (args.statusFilter === 'verified') {
		// Keep status semantics aligned with UI:
		// "verified" means email verified and not banned.
		addAndCondition(whereConditions, {
			field: 'banned',
			operator: 'eq',
			value: false
		});
		addAndCondition(whereConditions, {
			field: 'emailVerified',
			operator: 'eq',
			value: true
		});
	} else if (args.statusFilter === 'unverified') {
		// Keep status semantics aligned with UI:
		// "unverified" means email unverified and not banned.
		addAndCondition(whereConditions, {
			field: 'banned',
			operator: 'eq',
			value: false
		});
		addAndCondition(whereConditions, {
			field: 'emailVerified',
			operator: 'eq',
			value: false
		});
	}

	return whereConditions;
}

async function fetchProvidersForUsers(
	ctx: QueryCtx,
	userIds: string[]
): Promise<Map<string, string[]>> {
	if (userIds.length === 0) return new Map();
	const map = new Map<string, string[]>();

	// Chunk userIds to keep per-request size bounded
	const CHUNK_SIZE = 200;
	for (let i = 0; i < userIds.length; i += CHUNK_SIZE) {
		const chunk = userIds.slice(i, i + CHUNK_SIZE);
		let cursor: string | null = null;
		// Paginate through all accounts for this chunk
		for (let page = 0; page < 500; page++) {
			const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
				model: 'account',
				paginationOpts: { cursor, numItems: 200 },
				where: [{ field: 'userId', operator: 'in' as const, value: chunk }],
				select: ['userId', 'providerId']
			})) as AdapterFindManyResult;
			for (const account of result.page) {
				const a = account as { userId?: string; providerId?: string };
				if (a.userId && a.providerId) {
					const existing = map.get(a.userId) ?? [];
					existing.push(a.providerId);
					map.set(a.userId, existing);
				}
			}
			if (result.isDone || !result.continueCursor) break;
			cursor = result.continueCursor;
		}
	}

	// Sort providers for stable UI ordering
	for (const [userId, providers] of map) {
		providers.sort();
		map.set(userId, providers);
	}

	return map;
}

async function fetchUserIdsForProvider(
	ctx: QueryCtx,
	provider: ProviderFilter
): Promise<Set<string>> {
	const accounts: Array<{ userId?: string }> = [];
	let cursor: string | null = null;
	// Bounded: paginate through all accounts with this provider
	for (let page = 0; page < 500; page++) {
		const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'account',
			paginationOpts: { cursor, numItems: 200 },
			where: [{ field: 'providerId', operator: 'eq' as const, value: provider }],
			select: ['userId']
		})) as AdapterFindManyResult;
		accounts.push(...(result.page as Array<{ userId?: string }>));
		if (result.isDone || !result.continueCursor) break;
		cursor = result.continueCursor;
	}
	return new Set(accounts.map((a) => a.userId).filter(Boolean) as string[]);
}

function mapAdminUser(user: BetterAuthUser, providers: string[] = []): AdminUserData {
	return {
		id: user._id,
		name: user.name,
		email: user.email,
		emailVerified: user.emailVerified,
		image: user.image,
		role: user.role ?? 'user',
		banned: user.banned ?? false,
		banReason: user.banReason,
		banExpires: user.banExpires,
		providers,
		createdAt: user.createdAt,
		updatedAt: user.updatedAt
	};
}

export async function countUsersWithFilters(
	ctx: QueryCtx,
	whereConditions: AdapterWhereCondition[]
): Promise<number> {
	if (whereConditions.length === 0) {
		return (await getCounters(ctx)).totalUsers;
	}

	let count = 0;
	let cursor: string | null = null;
	for (let page = 0; page < 500; page++) {
		const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			paginationOpts: { cursor, numItems: 1000 },
			where: accountUsersWhere(whereConditions),
			select: ['id']
		})) as AdapterFindManyResult;
		count += result.page.length;
		if (result.isDone || !result.continueCursor) break;
		cursor = result.continueCursor;
	}
	return count;
}

export async function getRecentDashboardMetrics(
	ctx: QueryCtx,
	oneDayAgo: number,
	sevenDaysAgo: number
): Promise<{ activeIn24h: number; recentSignups: number }> {
	const activeUsers = new Set<string>();
	let recentSignups = 0;

	await Promise.all([
		(async () => {
			let cursor: string | null = null;
			for (let page = 0; page < 500; page++) {
				const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
					model: 'session',
					paginationOpts: { cursor, numItems: 1000 },
					where: [{ field: 'updatedAt', operator: 'gt', value: oneDayAgo }],
					select: ['userId']
				})) as AdapterFindManyResult;
				for (const row of result.page as Array<{ userId?: string }>) {
					if (row.userId) activeUsers.add(row.userId);
				}
				if (result.isDone || !result.continueCursor) break;
				cursor = result.continueCursor;
			}
		})(),
		(async () => {
			let cursor: string | null = null;
			for (let page = 0; page < 500; page++) {
				const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
					model: 'user',
					paginationOpts: { cursor, numItems: 1000 },
					sortBy: { field: 'createdAt', direction: 'desc' },
					where: accountUsersWhere([]),
					select: ['id', 'createdAt']
				})) as AdapterFindManyResult;

				let reachedCutoff = false;
				for (const row of result.page as Array<{ createdAt?: number }>) {
					if ((row.createdAt ?? 0) <= sevenDaysAgo) {
						reachedCutoff = true;
						break;
					}
					recentSignups += 1;
				}
				if (reachedCutoff || result.isDone || !result.continueCursor) break;
				cursor = result.continueCursor;
			}
		})()
	]);

	return { activeIn24h: await countAccountUsers(ctx, [...activeUsers]), recentSignups };
}

async function countAccountUsers(ctx: QueryCtx, userIds: string[]): Promise<number> {
	const CHUNK_SIZE = 200;
	let count = 0;
	for (let i = 0; i < userIds.length; i += CHUNK_SIZE) {
		const chunk = userIds.slice(i, i + CHUNK_SIZE);
		const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			paginationOpts: { cursor: null, numItems: chunk.length },
			where: accountUsersWhere([{ field: '_id', operator: 'in', value: chunk }]),
			select: ['_id']
		})) as AdapterFindManyResult;
		count += result.page.length;
	}
	return count;
}

export async function readUsersPage(ctx: QueryCtx, args: typeof ListUsersArgsSchema.Type) {
	const whereConditions = buildUserWhereConditions({
		roleFilter: args.roleFilter,
		statusFilter: args.statusFilter
	});
	const isProviderSort = args.sortBy?.field === 'provider';
	const sortBy = isProviderSort ? DEFAULT_USER_SORT : (args.sortBy ?? DEFAULT_USER_SORT);

	if (args.search?.trim() || args.providerFilter || isProviderSort) {
		const allUsers = await fetchAllUsersWithFilters(ctx, { whereConditions, sortBy });
		let filteredUsers = applyUserSearch(allUsers, args.search);

		if (args.providerFilter) {
			const providerUserIds = await fetchUserIdsForProvider(ctx, args.providerFilter);
			filteredUsers = filteredUsers.filter((u) => providerUserIds.has(u._id));
		}

		if (isProviderSort) {
			const allProviderMap = await fetchProvidersForUsers(
				ctx,
				filteredUsers.map((u) => u._id)
			);
			const sortKeys = new Map<string, string>();
			for (const u of filteredUsers) {
				sortKeys.set(u._id, (allProviderMap.get(u._id) ?? []).join(','));
			}
			const dir = args.sortBy?.direction === 'asc' ? 1 : -1;
			filteredUsers.sort((a, b) => {
				return dir * (sortKeys.get(a._id) ?? '').localeCompare(sortKeys.get(b._id) ?? '');
			});
		}

		const {
			items: usersPage,
			continueCursor,
			isDone
		} = sliceOffsetPage(filteredUsers, args.cursor, args.numItems);

		const providerMap = await fetchProvidersForUsers(
			ctx,
			usersPage.map((u) => u._id)
		);

		return {
			items: usersPage.map((u) => mapAdminUser(u, providerMap.get(u._id) ?? [])),
			continueCursor,
			isDone
		};
	}

	const rows: unknown[] = [];
	let cursor = args.cursor ?? null;
	let isDone = false;
	while (rows.length < args.numItems && !isDone) {
		const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			paginationOpts: { cursor, numItems: args.numItems - rows.length },
			sortBy,
			where: accountUsersWhere(whereConditions)
		})) as AdapterFindManyResult;
		rows.push(...result.page);
		isDone = result.isDone || !result.continueCursor;
		cursor = result.continueCursor ?? null;
	}

	const users = parseBetterAuthUsers(rows);
	const providerMap = await fetchProvidersForUsers(
		ctx,
		users.map((u) => u._id)
	);

	return {
		items: users.map((u) => mapAdminUser(u, providerMap.get(u._id) ?? [])),
		continueCursor: isDone ? null : cursor,
		isDone
	};
}

export async function countMatchingUsers(ctx: QueryCtx, args: typeof UserCountArgsSchema.Type) {
	const whereConditions = buildUserWhereConditions({
		roleFilter: args.roleFilter,
		statusFilter: args.statusFilter
	});
	if (!args.search?.trim() && !args.providerFilter) {
		return await countUsersWithFilters(ctx, whereConditions);
	}
	const allUsers = await fetchAllUsersWithFilters(ctx, {
		whereConditions,
		sortBy: DEFAULT_USER_SORT
	});

	let filtered = applyUserSearch(allUsers, args.search);

	if (args.providerFilter) {
		const providerUserIds = await fetchUserIdsForProvider(ctx, args.providerFilter);
		filtered = filtered.filter((u) => providerUserIds.has(u._id));
	}

	return filtered.length;
}

export async function findUsersLastPage(
	ctx: QueryCtx,
	args: typeof UsersLastPageArgsSchema.Type
): Promise<{ page: number; cursor: string | null }> {
	const whereConditions = buildUserWhereConditions({
		roleFilter: args.roleFilter,
		statusFilter: args.statusFilter
	});
	const isProviderSort = args.sortBy?.field === 'provider';
	const sortBy = isProviderSort ? DEFAULT_USER_SORT : (args.sortBy ?? DEFAULT_USER_SORT);
	const pageSize = Number.isFinite(args.numItems) && args.numItems > 0 ? args.numItems : 10;
	const strideSize = Math.max(pageSize, 1000);

	let total: number;
	if (!args.search?.trim() && !args.providerFilter) {
		total = await countUsersWithFilters(ctx, whereConditions);
	} else {
		const allUsers = await fetchAllUsersWithFilters(ctx, { whereConditions, sortBy });
		let filtered = applyUserSearch(allUsers, args.search);
		if (args.providerFilter) {
			const providerUserIds = await fetchUserIdsForProvider(ctx, args.providerFilter);
			filtered = filtered.filter((u) => providerUserIds.has(u._id));
		}
		total = filtered.length;
	}
	const offsetLastPage = resolveOffsetLastPage(total, pageSize);
	const isOffsetMode = !!args.search?.trim() || !!args.providerFilter || isProviderSort;
	if (isOffsetMode || offsetLastPage.cursor === null) {
		return offsetLastPage;
	}

	const lastPage = offsetLastPage.page;
	const targetOffset = (lastPage - 1) * pageSize;

	let offset = 0;
	let cursor: string | null = null;

	while (offset < targetOffset) {
		const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			paginationOpts: { cursor, numItems: Math.min(strideSize, targetOffset - offset) },
			sortBy,
			where: accountUsersWhere(whereConditions)
		})) as AdapterFindManyResult;

		if (result.isDone || !result.continueCursor) break;

		cursor = result.continueCursor;
		offset += result.page.length;
	}

	return {
		page: lastPage,
		cursor
	};
}

export async function readDashboardMetrics(ctx: QueryCtx, now: number) {
	const oneDayAgo = now - 24 * 60 * 60 * 1000;
	const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
	const [counters, recent] = await Promise.all([
		getCounters(ctx),
		getRecentDashboardMetrics(ctx, oneDayAgo, sevenDaysAgo)
	]);

	return {
		totalUsers: counters.totalUsers,
		adminCount: counters.adminCount,
		bannedCount: counters.bannedCount,
		activeIn24h: recent.activeIn24h,
		recentSignups: recent.recentSignups
	};
}
