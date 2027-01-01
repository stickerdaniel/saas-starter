<script lang="ts">
	import MarketingLayout from '../(marketing)/+layout.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<MarketingLayout {data} {children} />
