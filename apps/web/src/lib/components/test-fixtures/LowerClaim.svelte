<script lang="ts">
	import { claim } from '#lib/interruptions.svelte.ts';

	const interruption = claim('passkey', () => 'show');
</script>

{#if interruption.shows}
	<div data-testid="lower-interruption"></div>
{/if}
