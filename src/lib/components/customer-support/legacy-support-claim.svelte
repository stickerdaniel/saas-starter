<script lang="ts">
	import { onMount } from 'svelte';
	import { ConvexError } from 'convex/values';
	import { useConvexClient } from 'convex-svelte';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { ensureSession } from '#lib/auth/visitor-session.js';
	import { api } from '#lib/convex/_generated/api.js';
	import type { SUPPORT_ERROR_CODES } from '#lib/confect/support/errors.js';
	import { clearSupportUserId, supportUserId } from './support-user-id.svelte.ts';

	const auth = useAuth();
	const convexClient = useConvexClient();
	let claiming = false;

	const legacyIdRefused: (typeof SUPPORT_ERROR_CODES)['anonymousUserInvalid'] =
		'SUPPORT_ANONYMOUS_USER_INVALID';

	const refused = (error: unknown) =>
		error instanceof ConvexError &&
		typeof error.data === 'object' &&
		error.data !== null &&
		'code' in error.data &&
		error.data.code === legacyIdRefused;

	onMount(() => {
		ensureSession().catch(() => console.warn('[SupportMigration.signInVisitor] Failed'));
	});

	$effect(function claimLegacyThreadsEffect() {
		const legacyUserId = supportUserId.current;
		if (claiming || !auth.isVisitor || !legacyUserId) return;
		claiming = true;
		convexClient
			.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
			.then(clearSupportUserId)
			.catch((error: unknown) => {
				if (refused(error)) clearSupportUserId();
				else console.error('[SupportMigration.claimLegacyThreads] Failed');
			});
	});
</script>
