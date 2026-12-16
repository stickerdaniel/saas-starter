<script lang="ts">
	import { cn, type WithElementRef } from '#lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		surface = 'default',
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLElement>> & {
		/** `sidebar` continues the sidebar color in light mode behind a full-height composer. */
		surface?: 'default' | 'sidebar';
	} = $props();
</script>

<main
	bind:this={ref}
	data-slot="sidebar-inset"
	class={cn(
		'relative flex w-full flex-1 flex-col bg-background',
		'md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:transition-[margin,border-radius,box-shadow] md:peer-data-[variant=inset]:duration-(--sidebar-duration) md:peer-data-[variant=inset]:ease-(--sidebar-ease)',
		'md:peer-data-[variant=inset]:peer-data-[collapsible=icon]:ml-2',
		'md:peer-data-[variant=inset]:peer-data-[collapsible=offcanvas]:m-0 md:peer-data-[variant=inset]:peer-data-[collapsible=offcanvas]:rounded-none md:peer-data-[variant=inset]:peer-data-[collapsible=offcanvas]:shadow-none',
		surface === 'sidebar' && 'bg-sidebar dark:bg-background',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</main>
