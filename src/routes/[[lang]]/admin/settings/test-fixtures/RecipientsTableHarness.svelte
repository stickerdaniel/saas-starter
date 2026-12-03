<script lang="ts">
	import type { ConvexClient } from 'convex/browser';
	import { setConvexClientContext } from 'convex-svelte';
	import NotificationRecipientsTable from '../notification-recipients-table.svelte';

	let { client }: { client: ConvexClient } = $props();
	// svelte-ignore state_referenced_locally
	setConvexClientContext(client);
</script>

<NotificationRecipientsTable />
