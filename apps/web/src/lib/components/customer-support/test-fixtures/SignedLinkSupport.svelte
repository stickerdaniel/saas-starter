<script lang="ts">
	import { untrack } from 'svelte';
	import { createSvelteAuthClient } from '@mmailaender/convex-better-auth-svelte/svelte';
	import { trackSessionKind } from '#lib/auth/account-auth.svelte.ts';
	import CustomerSupport from '../customer-support.svelte';

	let { options }: { options: Parameters<typeof createSvelteAuthClient>[0] } = $props();

	createSvelteAuthClient(untrack(() => options));
	trackSessionKind();
</script>

<CustomerSupport />
