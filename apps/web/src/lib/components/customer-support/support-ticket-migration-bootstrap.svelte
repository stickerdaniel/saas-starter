<script lang="ts">
	import { browser } from '$app/env';
	import { isAnonymousUser } from '@repo/backend/confect/utils/anonymousUser.ts';
	import { supportUserId } from './support-user-id.svelte.ts';
</script>

{#if browser && isAnonymousUser(supportUserId.current)}
	{#await import('./legacy-support-claim.svelte') then { default: LegacySupportClaim }}
		<LegacySupportClaim />
	{/await}
{/if}
