<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import * as Tabs from '@repo/ui/src/components/ui/tabs/index.ts';
	import * as Tooltip from '@repo/ui/src/components/ui/tooltip/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import AdminThreadRow from '@repo/ui/src/components/ui/owned/admin-thread-row.svelte';
	import { Badge, type BadgeVariant } from '@repo/ui/src/components/ui/badge/index.ts';
	import { Skeleton } from '@repo/ui/src/components/ui/skeleton/index.ts';
	import AvatarHeading from '#lib/components/customer-support/avatar-heading.svelte';
	import SearchIcon from '@lucide/svelte/icons/search';
	import InboxIcon from '@lucide/svelte/icons/inbox';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import IconSwap from '@repo/ui/src/components/ui/icon-swap/icon-swap.svelte';
	import Loader2Icon from '@lucide/svelte/icons/loader-2';
	import { formatDistanceToNow } from 'date-fns';
	import type { PaginationStatus } from 'convex/browser';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { T, getTranslate } from '@tolgee/svelte';
	import { InfiniteLoader } from 'svelte-infinite';
	import { page } from '$app/state';
	import { markdownPreview } from '#lib/chat/markdown-preview.ts';
	import { getDateFnsLocale } from '#lib/utils/date-fns-locale.js';

	const dateFnsLocale = $derived(getDateFnsLocale(page.data.lang));

	const { t } = getTranslate();

	const LOAD_MORE_COUNT = 25;

	type FilterMode = 'all' | 'unassigned' | 'my-inbox';

	interface Thread {
		_id: string;
		_creationTime: number;
		userId?: string;
		title?: string;
		summary?: string;
		status: 'active' | 'archived';
		supportMetadata: {
			_id: string;
			_creationTime: number;
			threadId: string;
			userId?: string;
			status: 'open' | 'done';
			assignedTo?: string;
			isHandedOff?: boolean;
			awaitingAdminResponse?: boolean;
			priority?: 'low' | 'medium' | 'high';
			pageUrl?: string;
			notificationEmail?: string;
			createdAt: number;
			updatedAt: number;
		};
		lastMessage?: string;
		lastMessageAt?: number;
		userName?: string;
		userEmail?: string;
		userImage?: string;
	}

	const PRIORITY_VARIANTS: Record<
		NonNullable<Thread['supportMetadata']['priority']>,
		BadgeVariant
	> = {
		low: 'bordered-success',
		medium: 'bordered-warning',
		high: 'bordered-destructive'
	};

	const PRIORITY_LABEL_KEYS = {
		low: 'admin.support.priority.low',
		medium: 'admin.support.priority.medium',
		high: 'admin.support.priority.high'
	} as const satisfies Record<NonNullable<Thread['supportMetadata']['priority']>, string>;

	const STATUS_LABEL_KEYS = {
		open: 'admin.support.status.open',
		done: 'admin.support.status.done'
	} as const satisfies Record<Thread['supportMetadata']['status'], string>;

	let {
		filterMode,
		statusFilter,
		searchQuery,
		threads = [],
		selectedThreadId,
		status,
		isLoading,
		error,
		queryIdentity,
		cachedCount,
		onFilterChange,
		onStatusChange,
		onSearchChange,
		onThreadSelect,
		onLoadMore
	}: {
		filterMode: FilterMode;
		statusFilter: 'open' | 'done';
		searchQuery: string;
		threads?: Thread[];
		selectedThreadId: string | null | undefined;
		/** The paginated query's own status, which it keeps while a changed query loads. */
		status: PaginationStatus;
		/** True from the moment the query's arguments change until their first answer. */
		isLoading: boolean;
		error?: Error | undefined;
		/** Changes exactly when the arguments of the paginated query change. */
		queryIdentity: string;
		cachedCount?: number;
		onFilterChange: (mode: FilterMode) => void;
		onStatusChange: (status: 'open' | 'done') => void;
		onSearchChange: (query: string) => void;
		onThreadSelect: (id: string) => void;
		onLoadMore: (numItems: number) => boolean;
	} = $props();

	// Bits UI drops touch pointers in its hover handlers, so the truncated filter
	// labels are unreachable on a phone. Drive the tooltips from one open mode
	// instead: hover, focus and outside dismissal keep writing through the
	// binding, and a tap re-opens the tooltip that the trigger's own click
	// handler closes.
	let openLabel = $state<FilterMode | null>(null);
	let tapPointerType: string | null = null;
	let isPointerDown = false;

	// A tooltip that repeats a fully visible label is noise, so every segment
	// reports whether it actually clips its text and only a clipped one may open.
	// The gate lives in the open state rather than in the tooltip's `disabled`
	// prop, because that prop puts `data-disabled` on the shared button and Bits
	// UI's roving focus skips every tab carrying it.
	let clippedLabels = $state<Record<FilterMode, boolean>>({
		'my-inbox': false,
		all: false,
		unassigned: false
	});

	function trackLabelClip(mode: FilterMode) {
		return (node: HTMLElement) => {
			let disposed = false;

			const measure = () => {
				if (disposed) return;
				// Both widths are rounded, so ignore a single pixel of difference
				// instead of promising an ellipsis nobody can see.
				const clipped = node.scrollWidth - node.clientWidth > 1;
				clippedLabels[mode] = clipped;
				if (!clipped && openLabel === mode) openLabel = null;
			};

			measure();
			// A fallback font measures differently than the loaded one.
			node.ownerDocument.fonts?.ready.then(measure);

			// The segment resizes with the pane, while the label itself changes with
			// the locale without resizing its clamped span.
			const resizeObserver = new ResizeObserver(measure);
			resizeObserver.observe(node);
			const textObserver = new MutationObserver(measure);
			textObserver.observe(node, { characterData: true, childList: true, subtree: true });

			return () => {
				disposed = true;
				resizeObserver.disconnect();
				textObserver.disconnect();
			};
		};
	}

	function setLabelOpen(mode: FilterMode, open: boolean) {
		if (open) {
			if (clippedLabels[mode]) openLabel = mode;
		} else if (openLabel === mode) {
			openLabel = null;
		}
	}

	function labelTapProps(mode: FilterMode) {
		return {
			onpointerdown: (event: PointerEvent) => {
				tapPointerType = event.pointerType;
				isPointerDown = true;
			},
			onpointerup: () => {
				isPointerDown = false;
			},
			// A canceled touch never reaches pointerup, so Bits UI keeps its own
			// pointer-down flag raised and drops every focus that follows. Clear the
			// local tap state here and let the focus handler below open the tooltip.
			onpointercancel: () => {
				tapPointerType = null;
				isPointerDown = false;
			},
			// Guarded by the pointer state so a press still reveals the tooltip on its
			// own click instead of flashing it on the focus that precedes the click.
			onfocus: () => {
				if (!isPointerDown && clippedLabels[mode]) openLabel = mode;
			},
			onclick: () => {
				const wasTap = tapPointerType === 'touch';
				tapPointerType = null;
				isPointerDown = false;
				if (wasTap && clippedLabels[mode]) openLabel = mode;
			}
		};
	}

	// Skeleton count: use cached count or default to 6
	const skeletonCount = $derived(cachedCount ?? 6);

	// Derived state for toggle (true = showing open, false = showing done)
	let showingOpen = $derived(statusFilter === 'open');

	function toggleFilter() {
		onStatusChange(showingOpen ? 'done' : 'open');
	}

	// A page is on its way, or a changed query has not answered yet. While its
	// arguments change the query keeps its previous status, including Exhausted,
	// so only the loading flag tells that status apart from the current query's.
	const isBusy = $derived(isLoading || status === 'LoadingFirstPage' || status === 'LoadingMore');
	const isExhausted = $derived(!isLoading && status === 'Exhausted');
	const canRequest = $derived(!error && !isLoading && status === 'CanLoadMore');
	const isLoadingMore = $derived(!error && status === 'LoadingMore');

	// What the list shows, read from the query alone so that a failure appears
	// whether or not a load attempt is waiting for it. Rows stay on screen while
	// more load and while a changed query resolves; skeletons only fill an empty
	// list.
	const view = $derived.by(() => {
		if (error && threads.length === 0) return 'initial-error';
		if (threads.length > 0) return 'list';
		if (isBusy) return 'waiting';
		if (isExhausted) return 'empty';
		return 'list';
	});
</script>

<div class="flex h-full flex-col">
	<!-- Filters -->
	<div class="shrink-0 space-y-3 border-b p-4 dark:bg-background">
		<!-- Search & Status Filter Row -->
		<div class="flex gap-3">
			<!-- Search -->
			<div class="relative flex-1">
				<SearchIcon class="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
				<Input
					placeholder={$t('admin.support.search.placeholder')}
					adornment="leading-icon"
					value={searchQuery}
					oninput={(e) => onSearchChange(e.currentTarget.value)}
				/>
			</div>

			<!-- Status Filter (Animated Toggle) -->
			<Button
				onclick={toggleFilter}
				variant="outline"
				size="icon"
				aria-label={showingOpen
					? $t('admin.support.filter_showing_open')
					: $t('admin.support.filter_showing_completed')}
			>
				<IconSwap showSecond={!showingOpen} class="size-4">
					{#snippet first()}
						<InboxIcon class="size-4" />
					{/snippet}
					{#snippet second()}
						<ArchiveIcon class="size-4" />
					{/snippet}
				</IconSwap>
			</Button>
		</div>

		<!-- Filter Tabs -->
		<Tabs.Root value={filterMode} onValueChange={(v) => onFilterChange(v as FilterMode)}>
			<Tabs.List class="w-full">
				<Tooltip.Root
					delayDuration={400}
					bind:open={() => openLabel === 'my-inbox', (open) => setLabelOpen('my-inbox', open)}
				>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<!-- The tooltip trigger props carry data-slot="tooltip-trigger"; restate the
								 tabs slot after them so tabs-list.svelte still finds the active trigger.
								 They also carry an empty aria-describedby, because Bits UI strips the id
								 from the rendered tooltip content. Drop the dangling reference and hide
								 the content: each tab already exposes its full label. -->
							<Tabs.Trigger
								{...mergeProps(props, labelTapProps('my-inbox'))}
								data-slot="tabs-trigger"
								aria-describedby={undefined}
								value="my-inbox"
								size="compact"
							>
								<span class="min-w-0 truncate" {@attach trackLabelClip('my-inbox')}
									><T keyName="admin.support.filter.my_inbox" /></span
								>
							</Tabs.Trigger>
						{/snippet}
					</Tooltip.Trigger>
					<Tooltip.Content side="bottom" aria-hidden="true"
						>{$t('admin.support.filter.my_inbox')}</Tooltip.Content
					>
				</Tooltip.Root>
				<Tooltip.Root
					delayDuration={400}
					bind:open={() => openLabel === 'all', (open) => setLabelOpen('all', open)}
				>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<Tabs.Trigger
								{...mergeProps(props, labelTapProps('all'))}
								data-slot="tabs-trigger"
								aria-describedby={undefined}
								value="all"
								size="compact"
							>
								<span class="min-w-0 truncate" {@attach trackLabelClip('all')}
									><T keyName="admin.support.filter.all" /></span
								>
							</Tabs.Trigger>
						{/snippet}
					</Tooltip.Trigger>
					<Tooltip.Content side="bottom" aria-hidden="true"
						>{$t('admin.support.filter.all')}</Tooltip.Content
					>
				</Tooltip.Root>
				<Tooltip.Root
					delayDuration={400}
					bind:open={() => openLabel === 'unassigned', (open) => setLabelOpen('unassigned', open)}
				>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<Tabs.Trigger
								{...mergeProps(props, labelTapProps('unassigned'))}
								data-slot="tabs-trigger"
								aria-describedby={undefined}
								value="unassigned"
								size="compact"
							>
								<span class="min-w-0 truncate" {@attach trackLabelClip('unassigned')}
									><T keyName="admin.support.filter.unassigned" /></span
								>
							</Tabs.Trigger>
						{/snippet}
					</Tooltip.Trigger>
					<Tooltip.Content side="bottom" aria-hidden="true"
						>{$t('admin.support.filter.unassigned')}</Tooltip.Content
					>
				</Tooltip.Root>
			</Tabs.List>
		</Tabs.Root>
	</div>

	<!-- Thread List -->
	<div class="relative flex-1">
		{#if view === 'initial-error'}
			<!-- Query error with nothing loaded; a failure with rows on screen is reported below them -->
			<div
				class="absolute inset-0 flex items-center justify-center p-8 text-center text-destructive"
				data-testid="admin-support-threads-error"
			>
				<T keyName="common.load_error" />
			</div>
		{:else if view === 'waiting'}
			<!-- Loading skeletons -->
			<div class="absolute inset-0 overflow-y-auto">
				{#each Array(skeletonCount) as _, i (i)}
					<div class="border-b p-4 dark:bg-muted/20">
						<div class="flex flex-col gap-2">
							<!-- AvatarHeading skeleton -->
							<div class="flex min-w-0 flex-1 items-center gap-2">
								<Skeleton class="size-8 shrink-0 rounded-full" />
								<div class="flex min-h-0 min-w-0 flex-col">
									<div class="flex h-5 items-center">
										<Skeleton class="h-4 w-48" />
									</div>
									<div class="flex h-[17.5px] items-center">
										<Skeleton class="h-3.5 w-32" />
									</div>
								</div>
							</div>

							<!-- Badges -->
							<div class="flex flex-wrap items-center gap-1.5 pl-10">
								<Skeleton class="h-5 w-10 rounded-4xl" />
								<Skeleton class="h-5 w-10 rounded-4xl" />
							</div>
						</div>
					</div>
				{/each}
			</div>
		{:else if view === 'list'}
			<!-- data-tolgee-restricted: thread previews may contain ZWNJ/ZWJ (tolgee/tolgee-js#3475) -->
			<div data-tolgee-restricted class="absolute inset-0 overflow-x-hidden overflow-y-auto">
				{#each threads as thread (thread._id)}
					<AdminThreadRow
						type="button"
						selected={thread._id === selectedThreadId}
						onclick={() => {
							if (thread._id !== selectedThreadId) {
								haptic.trigger('light');
								onThreadSelect(thread._id);
							}
						}}
					>
						<!-- Bounded to the row, so a long message ends in an ellipsis instead of under the pane edge -->
						<div class="flex w-full min-w-0 flex-col gap-2">
							<AvatarHeading
								image={thread.userImage}
								title={markdownPreview(thread.lastMessage) ||
									$t('admin.support.thread.no_messages')}
								subtitle={`${thread.userName || thread.userEmail || thread.supportMetadata.notificationEmail || $t('admin.support.anonymous')}, ${formatDistanceToNow(new Date(thread.lastMessageAt || thread._creationTime), { locale: dateFnsLocale, addSuffix: true })}`}
								fallbackText={thread.userName}
								bold={false}
							/>

							<!-- Badges -->
							<div class="flex flex-wrap items-center gap-1.5 pl-10">
								{#if thread.supportMetadata.status === 'open' && thread.supportMetadata.awaitingAdminResponse}
									<Badge variant="default"><T keyName="admin.support.thread.badge.new" /></Badge>
								{/if}
								{#if thread.supportMetadata.priority}
									<Badge variant={PRIORITY_VARIANTS[thread.supportMetadata.priority]}>
										{$t(PRIORITY_LABEL_KEYS[thread.supportMetadata.priority])}
									</Badge>
								{/if}
								{#if thread.supportMetadata.status}
									<Badge variant="secondary">
										{$t(STATUS_LABEL_KEYS[thread.supportMetadata.status])}
									</Badge>
								{/if}
							</div>
						</div>
					</AdminThreadRow>
				{/each}

				<!-- The region outlives every message it carries: a status container
				     that appears already holding its text is not reliably read out, and
				     the failure can arrive in any pagination status, including after the
				     last page. It stays empty, and so invisible, while nothing failed.
				     It offers no retry, because the query has none; the list loads on
				     by itself once the subscription recovers. -->
				<div role="status">
					{#if error}
						<p class="p-4 text-center text-sm text-balance text-destructive">
							{$t('admin.support.thread.load_failed')}
						</p>
					{/if}
				</div>

				<InfiniteLoader
					unstyled
					disabled={!canRequest}
					resetKey={queryIdentity}
					triggerLoad={() => void onLoadMore(LOAD_MORE_COUNT)}
				>
					<!-- The library's fallbacks for these states render English copy. -->
					{#snippet loading()}{/snippet}
					{#snippet coolingOff()}{/snippet}
				</InfiniteLoader>

				<div
					class="flex flex-col items-center justify-center py-8"
					aria-busy={isLoadingMore}
					aria-live="polite"
				>
					{#if isLoadingMore}
						<div class="flex items-center justify-center border-b p-4">
							<Loader2Icon class="size-5 text-muted-foreground motion-safe:animate-spin" />
							<span class="ml-2 text-sm text-muted-foreground"
								><T keyName="admin.support.thread.loading" /></span
							>
						</div>
					{/if}
				</div>
			</div>
		{:else}
			<div
				class="absolute inset-0 flex items-center justify-center p-8 text-center text-muted-foreground"
			>
				<T keyName={showingOpen ? 'admin.support.no_open_chats' : 'admin.support.no_done_chats'} />
			</div>
		{/if}
	</div>
</div>
