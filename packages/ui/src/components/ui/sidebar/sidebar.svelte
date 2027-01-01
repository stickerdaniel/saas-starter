<script lang="ts">
	import { getTranslate } from '@tolgee/svelte';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import { cn, type WithElementRef } from '#lib/utils.js';
	import type { ComponentProps } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { SIDEBAR_WIDTH_MOBILE } from './constants.js';
	import { useSidebar } from './context.svelte.ts';

	const { t } = getTranslate();

	let {
		ref = $bindable(null),
		side = 'left',
		variant = 'sidebar',
		collapsible = 'offcanvas',
		mobileSheetContentProps,
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		side?: 'left' | 'right';
		variant?: 'sidebar' | 'floating' | 'inset';
		collapsible?: 'offcanvas' | 'icon' | 'none';
		mobileSheetContentProps?: Pick<
			ComponentProps<typeof Sheet.Content>,
			'onEscapeKeydown' | 'onInteractOutside' | 'onCloseAutoFocus'
		>;
	} = $props();

	const sidebar = useSidebar();

	function finishSiblingTransitions(node: HTMLElement) {
		for (const sibling of node.parentElement?.children ?? []) {
			for (const animation of sibling.getAnimations?.() ?? []) {
				if (animation instanceof CSSTransition) animation.finish();
			}
		}
	}
</script>

{#if collapsible === 'none'}
	<div
		class={cn(
			'flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground',
			className
		)}
		bind:this={ref}
		{...restProps}
	>
		{@render children?.()}
	</div>
{:else if sidebar.isMobile}
	<Sheet.Root bind:open={() => sidebar.openMobile, (v) => sidebar.setOpenMobile(v)} {...restProps}>
		<Sheet.Content
			bind:ref
			data-sidebar="sidebar"
			data-slot="sidebar"
			data-mobile="true"
			class={cn(
				// Starts below the top notices; the side variants match the sheet's own,
				// which pin it to the full viewport height.
				'w-(--sidebar-width) bg-sidebar p-0 text-sidebar-foreground data-[side=left]:top-(--top-notices-height,0px) data-[side=left]:h-auto data-[side=right]:top-(--top-notices-height,0px) data-[side=right]:h-auto [&>button]:hidden',
				className
			)}
			style="--sidebar-width: {SIDEBAR_WIDTH_MOBILE};"
			{side}
			{...mobileSheetContentProps}
		>
			<Sheet.Header class="sr-only">
				<Sheet.Title>{$t('aria.sidebar')}</Sheet.Title>
				<Sheet.Description>{$t('aria.mobile_sidebar_description')}</Sheet.Description>
			</Sheet.Header>
			<div class="flex h-full w-full flex-col">
				{@render children?.()}
			</div>
		</Sheet.Content>
	</Sheet.Root>
{:else}
	<div
		bind:this={ref}
		{@attach finishSiblingTransitions}
		class="group peer hidden text-sidebar-foreground md:block"
		data-state={sidebar.state}
		data-collapsible={sidebar.state === 'collapsed' ? collapsible : ''}
		data-variant={variant}
		data-side={side}
		data-slot="sidebar"
	>
		<!-- This is what handles the sidebar gap on desktop -->
		<div
			data-slot="sidebar-gap"
			class={cn(
				'relative w-(--sidebar-width) bg-transparent transition-[width] duration-(--sidebar-duration) ease-(--sidebar-ease)',
				'group-data-[collapsible=offcanvas]:w-0',
				'group-data-[side=right]:rotate-180',
				variant === 'floating' || variant === 'inset'
					? 'group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]'
					: 'group-data-[collapsible=icon]:w-(--sidebar-width-icon)'
			)}
		></div>
		<div
			data-slot="sidebar-container"
			class={cn(
				'fixed top-(--top-notices-height,0px) z-10 hidden h-svh-below-notices w-(--sidebar-width) transition-[left,right,width] duration-(--sidebar-duration) ease-(--sidebar-ease) md:flex',
				side === 'left'
					? 'start-0 group-data-[collapsible=offcanvas]:-start-(--sidebar-width)'
					: 'end-0 group-data-[collapsible=offcanvas]:-end-(--sidebar-width)',
				// Adjust the padding for floating and inset variants.
				variant === 'floating' || variant === 'inset'
					? 'p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]'
					: 'group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-e group-data-[side=right]:border-s',
				className
			)}
			{...restProps}
		>
			<div
				data-sidebar="sidebar"
				data-slot="sidebar-inner"
				class="flex size-full flex-col bg-sidebar group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:shadow-sm group-data-[variant=floating]:ring-1 group-data-[variant=floating]:ring-sidebar-border"
			>
				{@render children?.()}
			</div>
		</div>
	</div>
{/if}
