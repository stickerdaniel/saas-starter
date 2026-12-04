<script lang="ts">
	import { browser } from '$app/env';
	import { onMount } from 'svelte';
	import { ConvexError } from 'convex/values';
	import { useConvexClient } from 'convex-svelte';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { authClient } from '#lib/auth-client.js';
	import { signInVisitor } from '#lib/auth/visitor-session.js';
	import { api } from '#lib/convex/_generated/api.js';
	import { isAnonymousUser } from '#lib/confect/utils/anonymousUser.js';
	import { SUPPORT_ERROR_CODES } from '#lib/confect/support/errors.js';
	import { clearSupportUserId, supportUserId } from './support-user-id.svelte.ts';

	const auth = useAuth();
	const convexClient = useConvexClient();

	let session = $state<{ pending: boolean; userId: string | null }>({
		pending: true,
		userId: null
	});
	let signingIn = false;
	let claimed: string | null = null;

	onMount(() =>
		authClient.useSession().subscribe((s) => {
			session = { pending: s.isPending, userId: s.data?.user?.id ?? null };
		})
	);

	const refused = (error: unknown) =>
		error instanceof ConvexError &&
		typeof error.data === 'object' &&
		error.data !== null &&
		'code' in error.data &&
		error.data.code === SUPPORT_ERROR_CODES.anonymousUserInvalid;

	$effect(function signInLegacyVisitorEffect() {
		if (!browser || signingIn || session.pending || session.userId || auth.isLoading) return;
		if (!isAnonymousUser(supportUserId.current)) return;
		signingIn = true;
		signInVisitor()
			.catch(() => console.warn('[SupportMigration.signInVisitor] Failed'))
			.finally(() => {
				signingIn = false;
			});
	});

	$effect(function claimLegacyThreadsEffect() {
		if (!browser || !auth.isVisitor || !session.userId) return;
		const legacyUserId = supportUserId.current;
		if (!legacyUserId || !isAnonymousUser(legacyUserId)) return;
		const attempt = `${session.userId}:${legacyUserId}`;
		if (claimed === attempt) return;
		claimed = attempt;
		convexClient
			.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
			.then(clearSupportUserId)
			.catch((error: unknown) => {
				if (refused(error)) clearSupportUserId();
				else console.error('[SupportMigration.claimLegacyThreads] Failed');
			});
	});
</script>
