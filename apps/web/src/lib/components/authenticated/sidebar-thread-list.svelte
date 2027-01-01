<script lang="ts">
	import * as Sidebar from '@repo/ui/src/components/ui/sidebar/index.ts';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import autoAnimate from '@formkit/auto-animate';
	import { tick } from 'svelte';
	import { getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { MAX_AI_CHAT_TITLE_LENGTH } from '@repo/backend/confect/constants.ts';
	import { confirm } from '@repo/ui/src/components/ui/confirm-dialog/index.ts';
	import * as DropdownMenu from '@repo/ui/src/components/ui/dropdown-menu/index.ts';
	import type { NavSubItem } from './types';

	const { t } = getTranslate();

	interface Props {
		items: NavSubItem[];
		/** Whether more threads exist server-side beyond the currently loaded items */
		hasMore: boolean;
		/** Requests a bigger thread page from the owning query */
		onShowMore: () => void;
		onRename: (threadId: string, title: string) => Promise<unknown>;
		onDelete: (threadId: string) => Promise<unknown>;
	}

	let { items, hasMore, onShowMore, onRename, onDelete }: Props = $props();

	const sidebar = Sidebar.useSidebar();
	// A title generated meanwhile changes the row, not the name being typed.
	let renaming = $state.raw<NavSubItem | null>(null);
	let afterMenuClose: (() => void) | undefined;

	const menuButtonId = (threadId: string) => `chat-options-${threadId}`;
	const menuButton = (threadId: string) => document.getElementById(menuButtonId(threadId));

	// The closing menu hands the focus back, so a field or dialog opens after it.
	function runAfterMenuClose(event: Event) {
		const run = afterMenuClose;
		afterMenuClose = undefined;
		if (!run) return;
		event.preventDefault();
		run();
	}

	function editTitle(input: HTMLInputElement) {
		input.focus();
		input.select();
	}

	async function endRename(threadId: string) {
		renaming = null;
		await tick();
		menuButton(threadId)?.focus();
	}

	async function saveTitle(value: string) {
		if (!renaming) return;
		const { id, label } = renaming;
		renaming = null;
		const title = value.trim();
		if (!title || title === label) return;
		try {
			await onRename(id, title);
		} catch {
			toast.error($t('ai_chat.thread.rename_failed'));
		}
	}

	function handleTitleKeydown(
		event: KeyboardEvent & { currentTarget: HTMLInputElement },
		threadId: string
	) {
		if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
		// Keeps Escape from closing the phone sidebar around the field.
		event.preventDefault();
		if (event.key === 'Enter') void saveTitle(event.currentTarget.value);
		void endRename(threadId);
	}

	function askToDelete(sub: NavSubItem) {
		const { id, isActive } = sub;
		const index = items.findIndex((item) => item.id === id);
		const section = listRef?.closest('[data-sidebar="group"]');
		confirm({
			title: $t('ai_chat.thread.delete_title'),
			description: $t('ai_chat.thread.delete_description', { title: sub.label }),
			confirmText: $t('ai_chat.thread.delete_confirm'),
			tone: 'destructive',
			onConfirm: async () => {
				try {
					await onDelete(id);
				} catch (error) {
					toast.error($t('ai_chat.thread.delete_failed'));
					throw error;
				}
			},
			returnFocus() {
				if (items.some((item) => item.id === id)) return menuButton(id);
				const next = items[Math.min(index, items.length - 1)];
				if (!isActive && next) return menuButton(next.id);
				return (
					document.querySelector<HTMLElement>('#main-content textarea') ??
					section?.querySelector<HTMLElement>('a')
				);
			}
		});
	}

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
					{#if renaming?.id === sub.id}
						<Sidebar.Input
							value={renaming.label}
							maxlength={MAX_AI_CHAT_TITLE_LENGTH}
							aria-label={$t('ai_chat.thread.name')}
							class="-my-0.5 -ml-1"
							{@attach editTitle}
							onkeydown={(event) => handleTitleKeydown(event, sub.id)}
							onblur={(event) => void saveTitle(event.currentTarget.value)}
						/>
					{:else}
						<Sidebar.MenuSubButton isActive={sub.isActive} onclick={() => haptic.trigger('light')}>
							{#snippet child({ props })}
								<a
									href={resolve(sub.url)}
									{...props}
									class="{props.class} flex items-center gap-1 group-has-aria-expanded/menu-sub-item:bg-sidebar-accent"
								>
									<span
										class={[
											'min-w-0 truncate group-has-focus-visible/menu-sub-item:mr-6 group-has-aria-expanded/menu-sub-item:mr-6 max-md:mr-6',
											sub.isActive && 'mr-6'
										]}>{sub.label}</span
									>
								</a>
							{/snippet}
						</Sidebar.MenuSubButton>
						<!-- Last-activity timestamp, revealed on row hover. Absolutely placed so
						     it never steals width from the title when hidden. The background is the
						     opaque match for the row's hover colour (sidebar-accent-hover), switching
						     to sidebar-accent only once the row is the active thread; pressing keeps
						     the hover colour (and dips with translate-y-px) to match the row. A left
						     mask fades that edge into the title, pure alpha so it never muddies the
						     colour. pointer-events-none keeps the row link clickable, pr-10 leaves the
						     right edge to the options button. -->
						{#if sub.timestamp}
							<span
								class="pointer-events-none absolute inset-y-0 -right-2 flex items-center justify-end overflow-hidden rounded-r-md bg-sidebar-accent-hover thread-timestamp-mask pr-10 pl-5 text-xs whitespace-nowrap text-muted-foreground opacity-0 group-hover/menu-sub-item:opacity-100 group-active/menu-sub-item:translate-y-px group-has-aria-expanded/menu-sub-item:hidden group-has-data-[active=true]/menu-sub-item:bg-sidebar-accent max-md:hidden"
							>
								{dateFormatter.format(sub.timestamp)}
							</span>
						{/if}
						<DropdownMenu.Root>
							<DropdownMenu.Trigger id={menuButtonId(sub.id)}>
								{#snippet child({ props })}
									<button
										type="button"
										{...props}
										aria-label={$t('ai_chat.thread.options', { title: sub.label })}
										class={[
											'absolute top-1 right-0 flex size-5 items-center justify-center rounded-md text-muted-foreground ring-sidebar-ring outline-hidden hover:text-sidebar-accent-foreground focus-visible:ring-2 aria-expanded:text-sidebar-accent-foreground max-md:after:absolute max-md:after:-inset-2',
											!sub.isActive &&
												'md:opacity-0 md:group-hover/menu-sub-item:opacity-100 md:group-has-focus-visible/menu-sub-item:opacity-100 md:aria-expanded:opacity-100'
										]}
									>
										<EllipsisIcon class="size-4" />
									</button>
								{/snippet}
							</DropdownMenu.Trigger>
							<DropdownMenu.Content
								class="w-40"
								side={sidebar.isMobile ? 'bottom' : 'right'}
								align={sidebar.isMobile ? 'end' : 'start'}
								onCloseAutoFocus={runAfterMenuClose}
							>
								<DropdownMenu.Item onSelect={() => (afterMenuClose = () => (renaming = sub))}>
									<PencilIcon />
									{$t('ai_chat.thread.rename')}
								</DropdownMenu.Item>
								<DropdownMenu.Item
									variant="destructive"
									onSelect={() =>
										(afterMenuClose = () => {
											menuButton(sub.id)?.focus();
											askToDelete(sub);
										})}
								>
									<Trash2Icon />
									{$t('ai_chat.thread.delete')}
								</DropdownMenu.Item>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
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
