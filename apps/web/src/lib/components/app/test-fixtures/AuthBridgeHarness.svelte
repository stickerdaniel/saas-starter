<script lang="ts">
	import { untrack } from 'svelte';
	import { createSvelteAuthClient } from '@mmailaender/convex-better-auth-svelte/svelte';
	import { trackSessionKind } from '#lib/auth/account-auth.svelte.ts';
	import AuthReader from './AuthReader.svelte';

	let {
		options,
		seen
	}: {
		options: Parameters<typeof createSvelteAuthClient>[0];
		seen?: (state: string) => void;
	} = $props();

	createSvelteAuthClient(untrack(() => options));
	if (untrack(() => seen)) trackSessionKind();
</script>

{#if seen}
	<AuthReader {seen} />
{/if}
