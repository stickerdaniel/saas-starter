<script lang="ts">
	import * as Sidebar from '@repo/ui/src/components/ui/sidebar/index.ts';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import autoAnimate from '@formkit/auto-animate';
	import { getTranslate } from '@tolgee/svelte';
	import type { NavSubItem } from './types';

	const { t } = getTranslate();

	interface Props {
		items: NavSubItem[];
		/** Whether more threads exist server-side beyond the currently loaded items */
		hasMore: boolean;
		/** Requests a bigger thread page from the owning query */
		onShowMore: () => void;
	}

	let { items, hasMore, onShowMore }: Props = $props();

	// Locale-aware compact timestamp ("05/30, 02:35 PM" / "30.05., 14:35"),
	// revealed on row hover. Reactive on the route language so switching locales
	// reformats live.
	const dateFormatter = $derived(
		new Intl.DateTimeFormat(page.data.lang ?? DEFAULT_LANGUAGE, {
			day: '2-digit',
			month: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		})
	);

	let listRef = $state<HTMLElement | null>(null);
	const animatedNodes = new WeakSet<HTMLElement>();

	$effect(() => {
		if (!listRef || animatedNodes.has(listRef)) return;
		autoAnimate(listRef, { duration: 180, easing: 'ease-out' });
		animatedNodes.add(listRef);
	});
</script>

{#if items.length > 0}
	<!-- The list mounts only once threads exist, so this fade runs on that
	     first paint. Later pages stay in the same node and do not replay it. -->
	<div class="sidebar-thread-enter">
		<!-- data-tolgee-restricted: thread previews may contain ZWNJ/ZWJ (tolgee/tolgee-js#3475) -->
		<Sidebar.MenuSub
			bind:ref={listRef}
			data-tolgee-restricted
			class="no-scrollbar max-h-[calc(var(--screen-height)-18rem)] overflow-y-auto"
		>
			{#each items as sub (sub.id)}
				<Sidebar.MenuSubItem>
					<Sidebar.MenuSubButton isActive={sub.isActive} onclick={() => haptic.trigger('light')}>
						{#snippet child({ props })}
							<a href={resolve(sub.url)} {...props} class="{props.class} flex items-center gap-1">
								<span class="min-w-0 truncate">{sub.label}</span>
							</a>
						{/snippet}
					</Sidebar.MenuSubButton>
					<!-- Last-activity timestamp, revealed on row hover. Absolutely placed so
				     it never steals width from the title when hidden. The background is the
				     opaque match for the row's hover colour (sidebar-accent-hover), switching
				     to sidebar-accent only once the row is the active thread; pressing keeps
				     the hover colour (and dips with translate-y-px) to match the row. A left
				     mask fades that edge into the title, pure alpha so it never muddies the
				     colour. pointer-events-none keeps the row link clickable. -->
					{#if sub.timestamp}
						<span
							class="pointer-events-none absolute inset-y-0 -right-2 flex items-center justify-end overflow-hidden rounded-r-md bg-sidebar-accent-hover thread-timestamp-mask pr-3 pl-5 text-xs whitespace-nowrap text-muted-foreground opacity-0 group-hover/menu-sub-item:opacity-100 group-active/menu-sub-item:translate-y-px group-has-data-[active=true]/menu-sub-item:bg-sidebar-accent"
						>
							{dateFormatter.format(sub.timestamp)}
						</span>
					{/if}
				</Sidebar.MenuSubItem>
			{/each}
			{#if hasMore}
				<Sidebar.MenuSubItem>
					<Sidebar.MenuSubButton>
						{#snippet child({ props })}
							<button
								type="button"
								{...props}
								onclick={() => {
									haptic.trigger('light');
									onShowMore();
								}}
							>
								{$t('app.sidebar.show_more')}
							</button>
						{/snippet}
					</Sidebar.MenuSubButton>
				</Sidebar.MenuSubItem>
			{/if}
		</Sidebar.MenuSub>
	</div>
{/if}

<style>
	/* Same entrance as the t3.chat thread list: opacity only, ease-out, 300ms.
	   `both` holds the first frame at 0 so the rows do not flash before they fade. */
	.sidebar-thread-enter {
		animation: sidebar-thread-fade 0.3s ease-out both;
	}

	@keyframes sidebar-thread-fade {
		0% {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.sidebar-thread-enter {
			animation: none;
		}
	}
</style>
