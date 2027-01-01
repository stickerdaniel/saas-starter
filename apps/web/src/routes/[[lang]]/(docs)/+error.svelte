<script lang="ts">
	import ErrorDisplay from '#lib/components/ErrorDisplay.svelte';
</script>

<div class="beside-docs grid">
	<ErrorDisplay />
</div>

<style>
	.beside-docs {
		min-height: calc(100svh - var(--docs-header-bottom));
	}
</style>
