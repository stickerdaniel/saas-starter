<script lang="ts">
	import { onMount } from 'svelte';

	let inTelegram = $state(false);

	onMount(() => {
		inTelegram = 'TelegramWebviewProxy' in window;
	});
</script>

<!-- iOS browsers draw the page beyond the window, behind their bars. Only sticky children of a
     transformed layer as tall as the page cover that area in Safari's in-app view and in Telegram.
     Safari's lower bar blurs the page behind it, Telegram's leaves it readable. -->
<div
	aria-hidden="true"
	class="pointer-events-none absolute inset-x-0 -top-76 bottom-0 z-30 flex transform-gpu flex-col justify-between overflow-clip lg:hidden"
>
	<div class="upper sticky h-80 bg-background"></div>
	{#if inTelegram}
		<div class="sticky -bottom-24 -mb-24 h-24 bg-background"></div>
	{/if}
</div>

<style>
	.upper {
		top: calc(var(--top-notices-height, 0px) - var(--spacing) * 76);
	}
</style>
