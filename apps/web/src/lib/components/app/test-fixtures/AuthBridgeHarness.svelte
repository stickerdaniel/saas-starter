<script lang="ts">
	import { untrack } from 'svelte';
	import { createSvelteAuthClient } from '@mmailaender/convex-better-auth-svelte/svelte';

	let { options }: { options: Parameters<typeof createSvelteAuthClient>[0] } = $props();

	createSvelteAuthClient(untrack(() => options));
</script>
