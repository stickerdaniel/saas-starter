<script lang="ts">
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import { cn, type WithElementRef } from '#lib/utils.js';
	import { untrack } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import {
		SIDEBAR_CLOSE_MS,
		SIDEBAR_COOKIE_MAX_AGE,
		SIDEBAR_COOKIE_NAME,
		SIDEBAR_EASE,
		SIDEBAR_OPEN_MS,
		SIDEBAR_WIDTH,
		SIDEBAR_WIDTH_ICON
	} from './constants.js';
	import { setSidebar } from './context.svelte.ts';

	type NavigationPaths = { from: { url: URL } | null; to: { url: URL } | null };

	let {
		ref = $bindable(null),
		open = $bindable(true),
		onOpenChange = () => {},
		afterNavigate,
		holdMobileOpen,
		class: className,
		style,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		open?: boolean;
		onOpenChange?: (open: boolean) => void;
		afterNavigate: (callback: (navigation: NavigationPaths) => void) => void;
		holdMobileOpen?: () => boolean;
	} = $props();

	const sidebar = setSidebar({
		open: () => open,
		setOpen: (value: boolean) => {
			open = value;
			onOpenChange(value);

			// This sets the cookie to keep the sidebar state.
			document.cookie = `${SIDEBAR_COOKIE_NAME}=${open}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`;
		}
	});

	const duration = $derived(sidebar.open ? SIDEBAR_OPEN_MS : SIDEBAR_CLOSE_MS);

	untrack(() => afterNavigate)(({ from, to }) => {
		const pathnameChanged = from !== null && from.url.pathname !== to?.url.pathname;
		if (!pathnameChanged && holdMobileOpen?.()) return;
		if (sidebar.isMobile && sidebar.openMobile) {
			sidebar.setOpenMobile(false);
		}
	});
</script>

<svelte:window onkeydown={sidebar.handleShortcutKeydown} />

<Tooltip.Provider delayDuration={0}>
	<div
		data-slot="sidebar-wrapper"
		style="--sidebar-width: {SIDEBAR_WIDTH}; --sidebar-width-icon: {SIDEBAR_WIDTH_ICON}; --sidebar-duration: {duration}ms; --sidebar-ease: {SIDEBAR_EASE}; {style}"
		class={cn(
			'group/sidebar-wrapper flex min-h-svh-below-notices w-full has-data-[variant=inset]:bg-sidebar motion-reduce:[--sidebar-duration:0ms]!',
			className
		)}
		bind:this={ref}
		{...restProps}
	>
		{@render children?.()}
	</div>
</Tooltip.Provider>
