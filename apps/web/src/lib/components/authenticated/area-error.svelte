<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import ErrorDisplay from '#lib/components/ErrorDisplay.svelte';

	let { home }: Pick<ComponentProps<typeof ErrorDisplay>, 'home'> = $props();
</script>

<!-- Fills the shell's panel down to its lower edge, past the shell's bottom padding. -->
<div class="panel -mb-4 grid md:-mb-6">
	<ErrorDisplay {home} />
</div>

<style>
	.panel {
		--above: 5rem;
		min-height: calc(100svh - var(--top-notices-height, 0px) - var(--above));
	}
	@media (width >= 48rem) {
		.panel {
			--above: 6.5rem;
		}
	}
</style>
