import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MutationCtx } from '../../../convex/_generated/server';
import { ADMIN_ERROR_CODES } from '../errors';
import { NOTIFICATION_PREFERENCE_ERROR_CODES } from './errors';
import { deactivateAdminPreferencesHelper, syncAdminPreferences } from './helpers';

const authUser = vi.hoisted(() => ({ current: { _id: 'admin_1', role: 'admin' } }));
vi.mock('../../authComponent', () => ({
	authComponent: {
		getAuthUser: vi.fn(async () => authUser.current),
		safeGetAuthUser: vi.fn(async () => authUser.current)
	}
}));

import {
	updatePreference,
	updatePreferences
} from '../../../convex/admin/notificationPreferences/mutations';

type Args = { emails: string[]; field: 'notifyNewSignups'; value: boolean };
type OneArgs = { email: string; field: 'notifyNewSignups'; value: boolean };
const handler = (
	updatePreferences as unknown as { _handler: (ctx: unknown, args: Args) => Promise<number> }
)._handler;
const oneHandler = (
	updatePreference as unknown as { _handler: (ctx: unknown, args: OneArgs) => Promise<number> }
)._handler;

type Preference = {
	_id: string;
	email: string;
	userId?: string;
	isAdminUser: boolean;
	notifyNewSignups: boolean;
	updatedAt: number;
};

/** One preference row per email, with signups off; `dormant` emails belong to demoted admins. */
function preferencesCtx(emails: string[], dormant: string[] = [], updatedAt = 0) {
	const rows: Preference[] = emails.map((email, index) => ({
		_id: `preference_${index}`,
		email,
		userId: dormant.includes(email) ? `user_${index}` : undefined,
		isAdminUser: false,
		notifyNewSignups: false,
		updatedAt
	}));
	const patch = vi.fn(async (_table: string, id: string, value: Partial<Preference>) => {
		Object.assign(
			rows.find((row) => row._id === id)!,
			value
		);
	});
	const db = {
		query: () => ({
			withIndex: (
				_index: string,
				configure: (q: { eq: (field: keyof Preference, value: unknown) => unknown }) => unknown
			) => {
				const bounds: Array<[keyof Preference, unknown]> = [];
				const range = {
					eq: (field: keyof Preference, value: unknown) => {
						bounds.push([field, value]);
						return range;
					}
				};
				configure(range);
				const matches = () =>
					rows.filter((row) => bounds.every(([field, value]) => row[field] === value));
				return {
					first: async () => matches()[0] ?? null,
					take: async (count: number) => matches().slice(0, count)
				};
			}
		}),
		patch,
		delete: async (_table: string, id: string) => {
			rows.splice(
				rows.findIndex((row) => row._id === id),
				1
			);
		}
	};
	const signups = () => Object.fromEntries(rows.map((row) => [row.email, row.notifyNewSignups]));
	const versions = () => rows.map((row) => row.updatedAt);
	return { ctx: { db, runQuery: async () => null }, rows, patch, signups, versions };
}

const emails = ['a@x.test', 'b@x.test', 'c@x.test'];
const toggleOn = (list: string[]): Args => ({
	emails: list,
	field: 'notifyNewSignups',
	value: true
});
const codeOf = (code: string) => expect.objectContaining({ data: { code } });

beforeEach(() => {
	authUser.current = { _id: 'admin_1', role: 'admin' };
});

describe('updatePreferences', () => {
	it('sets the toggle on every listed recipient', async () => {
		const { ctx, signups } = preferencesCtx(emails);

		await handler(ctx, toggleOn(emails));

		expect(signups()).toEqual({ 'a@x.test': true, 'b@x.test': true, 'c@x.test': true });
	});

	it('changes no recipient when one of them is dormant', async () => {
		const { ctx, patch, signups } = preferencesCtx(emails, ['c@x.test']);

		await expect(handler(ctx, toggleOn(emails))).rejects.toEqual(
			codeOf(NOTIFICATION_PREFERENCE_ERROR_CODES.dormant)
		);

		expect(patch).not.toHaveBeenCalled();
		expect(signups()).toEqual({ 'a@x.test': false, 'b@x.test': false, 'c@x.test': false });
	});

	it('changes no recipient when one email is unknown', async () => {
		const { ctx, patch } = preferencesCtx(emails);

		await expect(handler(ctx, toggleOn([...emails, 'missing@x.test']))).rejects.toEqual(
			codeOf(NOTIFICATION_PREFERENCE_ERROR_CODES.notFound)
		);

		expect(patch).not.toHaveBeenCalled();
	});

	it.each([
		['an empty list', []],
		['more than 50 emails', Array.from({ length: 51 }, (_, index) => `r${index}@x.test`)],
		['a duplicate email', ['a@x.test', 'b@x.test', 'a@x.test']]
	])('rejects %s before writing', async (_label, list) => {
		const { ctx, patch } = preferencesCtx([...new Set(list)]);

		await expect(handler(ctx, toggleOn(list))).rejects.toEqual(
			codeOf(NOTIFICATION_PREFERENCE_ERROR_CODES.invalidBatch)
		);

		expect(patch).not.toHaveBeenCalled();
	});

	it('changes no recipient when one email has two rows', async () => {
		const { ctx, patch, signups } = preferencesCtx([...emails, 'b@x.test']);

		await expect(handler(ctx, toggleOn(emails))).rejects.toThrow();

		expect(patch).not.toHaveBeenCalled();
		expect(Object.values(signups())).not.toContain(true);
	});

	it('accepts a full page of 50 emails', async () => {
		const page = Array.from({ length: 50 }, (_, index) => `r${index}@x.test`);
		const { ctx, patch } = preferencesCtx(page);

		await handler(ctx, toggleOn(page));

		expect(patch).toHaveBeenCalledTimes(50);
	});

	it('rejects a caller without the admin role', async () => {
		authUser.current = { _id: 'user_1', role: 'user' };
		const { ctx, patch } = preferencesCtx(emails);

		await expect(handler(ctx, toggleOn(emails))).rejects.toEqual(
			codeOf(ADMIN_ERROR_CODES.accessRequired)
		);

		expect(patch).not.toHaveBeenCalled();
	});
});

describe('the version a toggle returns', () => {
	const ahead = Date.now() + 60_000;

	it('is the updatedAt written to the row, above its previous one when the clock is behind', async () => {
		const { ctx, versions } = preferencesCtx(emails, [], ahead);

		const version = await oneHandler(ctx, {
			email: 'b@x.test',
			field: 'notifyNewSignups',
			value: true
		});

		expect(version).toBe(ahead + 1);
		expect(versions()).toEqual([ahead, ahead + 1, ahead]);
	});

	it('is the updatedAt written to every listed row, above each previous one', async () => {
		const { ctx, versions } = preferencesCtx(emails, [], ahead);

		const version = await handler(ctx, toggleOn(['a@x.test', 'c@x.test']));

		expect(version).toBe(ahead + 1);
		expect(versions()).toEqual([ahead + 1, ahead, ahead + 1]);
	});

	it('follows the clock when the clock is ahead of the row', async () => {
		const before = Date.now();
		const { ctx, versions } = preferencesCtx(emails);

		const version = await oneHandler(ctx, {
			email: 'a@x.test',
			field: 'notifyNewSignups',
			value: true
		});

		expect(version).toBeGreaterThanOrEqual(before);
		expect(versions()[0]).toBe(version);
	});
});

describe('the version an admin role change writes', () => {
	const ahead = Date.now() + 60_000;
	const asMutationCtx = (ctx: { db: unknown }) => ctx as unknown as MutationCtx;

	it('is above the previous one when a former admin is promoted again', async () => {
		const { ctx, versions } = preferencesCtx(['a@x.test'], ['a@x.test'], ahead);

		await syncAdminPreferences(asMutationCtx(ctx), { userId: 'user_0', email: 'a@x.test' });

		expect(versions()).toEqual([ahead + 1]);
	});

	it.each([
		{ newer: 'custom recipient', admin: ahead, custom: ahead + 5 },
		{ newer: 'admin', admin: ahead + 5, custom: ahead }
	])(
		'is above both rows when an admin takes over a custom recipient and the $newer row is newer',
		async ({ admin, custom }) => {
			const { ctx, rows, versions } = preferencesCtx(['a@x.test', 'b@x.test'], ['a@x.test'], ahead);
			rows[0].updatedAt = admin;
			rows[1].updatedAt = custom;

			await syncAdminPreferences(asMutationCtx(ctx), { userId: 'user_0', email: 'b@x.test' });

			expect(rows.map((row) => row.email)).toEqual(['b@x.test']);
			expect(versions()).toEqual([ahead + 6]);
		}
	);

	it('is above the previous one when a new admin claims a custom recipient', async () => {
		const { ctx, versions } = preferencesCtx(['a@x.test'], [], ahead);

		await syncAdminPreferences(asMutationCtx(ctx), { userId: 'user_new', email: 'a@x.test' });

		expect(versions()).toEqual([ahead + 1]);
	});

	it('is above the previous one when an admin is demoted', async () => {
		const { ctx, versions } = preferencesCtx(['a@x.test'], ['a@x.test'], ahead);

		await deactivateAdminPreferencesHelper(asMutationCtx(ctx), 'user_0');

		expect(versions()).toEqual([ahead + 1]);
	});
});
