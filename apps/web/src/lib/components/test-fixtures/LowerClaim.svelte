<script lang="ts">
	import { claim } from '#lib/interruptions.svelte.ts';

	const interruption = claim('lower', 100, () => 'show');
</script>

{#if interruption.shows}
	<div data-testid="lower-interruption"></div>
{/if}
