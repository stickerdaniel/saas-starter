import { useQuery } from 'convex-svelte';
import { api } from '@repo/backend/convex/_generated/api.js';

export function useSupportUnreadState() {
	const query = useQuery(api.support.readState.unreadAdminReplyCount, {});

	return {
		get count(): number {
			return query.data ?? 0;
		},
		get hasUnread(): boolean {
			return (query.data ?? 0) > 0;
		}
	};
}
