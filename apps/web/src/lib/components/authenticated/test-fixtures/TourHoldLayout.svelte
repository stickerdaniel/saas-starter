<script lang="ts">
	import HouseIcon from '@lucide/svelte/icons/house';
	import AuthenticatedLayout from '../authenticated-layout.svelte';

	let { holds }: { holds: boolean } = $props();
</script>

{#snippet bridge()}
	<span></span>
{/snippet}

<AuthenticatedLayout
	sidebarConfig={{ header: { icon: HouseIcon, href: '/en/app', title: 'App' }, navItems: [] }}
	user={{ name: 'Visitor', email: 'visitor@example.com' }}
	routePrefix="app"
	rootLabel="App"
	tour={{
		holdsMobileSheet: () => holds,
		sheetContentProps: {},
		requestStart: () => () => {},
		bridge
	}}
/>
