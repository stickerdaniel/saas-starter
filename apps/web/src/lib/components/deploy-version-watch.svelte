<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { updated } from '$app/state';
	import { checkVersionOnConvexServerErrors } from '#lib/hooks/deploy-version.ts';

	const convex = useConvexClient();

	$effect(() => checkVersionOnConvexServerErrors(window, convex.client, () => updated.check()));
</script>
