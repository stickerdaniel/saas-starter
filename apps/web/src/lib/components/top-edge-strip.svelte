<!-- iOS Safari draws the page behind its status and address bars. With "Allow Website Tinting" off,
     only a sticky child of a transformed layer as tall as the page covers that area. -->
<div
	aria-hidden="true"
	class="pointer-events-none absolute inset-x-0 -top-76 bottom-0 z-30 transform-gpu lg:hidden"
>
	<div class="strip sticky h-80 bg-background"></div>
</div>

<style>
	.strip {
		top: calc(var(--top-notices-height, 0px) - var(--spacing) * 76);
	}
</style>
