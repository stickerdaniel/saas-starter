<script lang="ts">
	import SupportTicketMigrationBootstrap from '#lib/components/customer-support/support-ticket-migration-bootstrap.svelte';
	import MarketingFooter from '#lib/components/marketing/marketing-footer.svelte';
	import MarketingHeader from '#lib/components/marketing/marketing-header.svelte';
	import TopEdgeStrip from '#lib/components/top-edge-strip.svelte';
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import type { LayoutData } from './$types';

	interface Props {
		data: LayoutData;
		children?: Snippet;
	}

	let { data, children }: Props = $props();
</script>

<SupportTicketMigrationBootstrap />
<MarketingHeader />
<div class="relative flex min-h-svh-below-notices flex-col pt-4 selectable sm:pt-0">
	<TopEdgeStrip />
	<main id="main-content" class={['flex-1', { grid: page.error }]}>
		{@render children?.()}
	</main>
	<MarketingFooter docsPublished={data.docsPublished} />
</div>
