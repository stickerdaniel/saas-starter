import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ownership', () => ({
	getSupportOwnerIdentity: vi.fn()
}));

import { getSupportOwnerIdentity } from '../ownership';
import { unreadAdminReplyCount } from '../../../convex/support/readState';

const getOwnerMock = getSupportOwnerIdentity as unknown as ReturnType<typeof vi.fn>;

type Fn<A, R> = { _handler: (ctx: unknown, args: A) => Promise<R> };

const countHandler = unreadAdminReplyCount as unknown as Fn<Record<string, never>, number>;

describe('support human-reply read state', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('returns zero without a session owner', async () => {
		getOwnerMock.mockResolvedValue(null);
		const ctx = { db: { query: vi.fn() } };

		await expect(countHandler._handler(ctx, {})).resolves.toBe(0);
		expect(ctx.db.query).not.toHaveBeenCalled();
	});

	it('uses the owner and unread index for the launcher count', async () => {
		getOwnerMock.mockResolvedValue({ ownerId: 'visitor_owner', isAnonymous: true });
		const take = vi.fn().mockResolvedValue([{ _id: 'support_1' }]);
		const withIndex = vi.fn((_name, configure) => {
			const eq = vi.fn().mockReturnThis();
			configure({ eq });
			expect(eq).toHaveBeenNthCalledWith(1, 'userId', 'visitor_owner');
			expect(eq).toHaveBeenNthCalledWith(2, 'hasUnreadAdminReply', true);
			return { take };
		});
		const ctx = { db: { query: vi.fn(() => ({ withIndex })) } };

		await expect(countHandler._handler(ctx, {})).resolves.toBe(1);
		expect(withIndex).toHaveBeenCalledWith('by_user_and_unread_admin_reply', expect.any(Function));
	});

	it('sums unread messages and treats a legacy unread thread as one', async () => {
		getOwnerMock.mockResolvedValue({ ownerId: 'visitor_owner', isAnonymous: true });
		const take = vi
			.fn()
			.mockResolvedValue([{ _id: 'support_1', unreadAdminReplyCount: 3 }, { _id: 'support_2' }]);
		const withIndex = vi.fn().mockReturnValue({ take });
		const ctx = { db: { query: vi.fn(() => ({ withIndex })) } };

		await expect(countHandler._handler(ctx, {})).resolves.toBe(4);
		expect(take).toHaveBeenCalledWith(10);
	});
});
