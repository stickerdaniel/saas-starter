<script lang="ts">
	import SupportTicketMigrationBootstrap from '#lib/components/customer-support/support-ticket-migration-bootstrap.svelte';
	import UpgradeReturn from '#lib/components/billing/upgrade-return.svelte';
	import { AuthenticatedLayout, getAppSidebarConfig } from '#lib/components/authenticated/index.js';
	import type {
		NavSubItem,
		ShellTour,
		ShellTourBridge
	} from '#lib/components/authenticated/types.js';
	import TourBridge from '#lib/components/tour/tour-bridge.svelte';
	import { AppTour } from '#lib/components/tour/tour-controller.svelte.ts';
	import { APP_SHELL_TOUR } from '#lib/components/tour/tours.ts';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { tick, onDestroy } from 'svelte';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { useQuery, useConvexClient } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import type { OptimisticLocalStore } from 'convex/browser';
	import type { FunctionReturnType } from 'convex/server';
	import { ConvexError } from 'convex/values';
	import { ConfirmDialog } from '@repo/ui/src/components/ui/confirm-dialog/index.ts';
	import { getTranslate } from '@tolgee/svelte';
	import type { LayoutData } from './$types';
	import type { Snippet } from 'svelte';

	const { t } = getTranslate();

	interface Props {
		children?: Snippet;
		data: LayoutData;
	}

	let { children, data }: Props = $props();

	const client = useConvexClient();

	const appTour = new AppTour(APP_SHELL_TOUR, {
		status: (expectedUserId) =>
			client.query(api.tours.status, { tourId: APP_SHELL_TOUR.id, expectedUserId }),
		progress: (expectedUserId, step) =>
			client.mutation(api.tours.progress, { tourId: APP_SHELL_TOUR.id, step, expectedUserId }),
		finish: (expectedUserId, outcome) =>
			client.mutation(api.tours.finish, {
				tourId: APP_SHELL_TOUR.id,
				outcome,
				expectedUserId
			}),
		finishFailed: () => toast.error($t('app.tour.save_failed'))
	});
	const shellTour: ShellTour = {
		holdsMobileSheet: () => appTour.holdsMobileSheet,
		sheetContentProps: appTour.sheetContentProps,
		requestStart: () => appTour.requestStart(),
		bridge: tourBridge
	};
	const viewer = $derived(data.viewer as typeof data.viewer & { role?: string });

	// Match the sidebar's initial display count; "Show more" bumps this limit,
	// which reactively re-runs the query for the rest.
	const THREAD_LOAD_MORE_STEP = 5;
	let threadListLimit = $state(10);
	const threadsQuery = useQuery(
		api.aiChat.threads.listThreads,
		() => ({ limit: threadListLimit }),
		{ keepPreviousData: true }
	);
	const aiChatThreads = $derived(threadsQuery.data?.threads ?? []);
	const aiChatThreadsHasMore = $derived(threadsQuery.data?.hasMore ?? false);
	function loadMoreThreads(): void {
		threadListLimit += THREAD_LOAD_MORE_STEP;
	}

	// Keep one empty thread ready so normal AI Chat navigation opens the
	// composer immediately. The route still resolves direct URLs without a
	// thread id as a fallback.
	const warmThreadQuery = useQuery(api.aiChat.threads.getWarmThread, {});
	const warmThreadId = $derived(warmThreadQuery.data?.threadId ?? null);
	const newChatUrl = $derived(
		localizedHref(warmThreadId ? `/app/ai-chat?thread=${warmThreadId}` : '/app/ai-chat')
	);

	type Threads = FunctionReturnType<typeof api.aiChat.threads.listThreads>['threads'];
	const updateThreadLists =
		(change: (threads: Threads) => Threads) => (store: OptimisticLocalStore) => {
			const listThreads = api.aiChat.threads.listThreads;
			for (const { args, value } of store.getAllQueries(listThreads)) {
				if (value) store.setQuery(listThreads, args, { ...value, threads: change(value.threads) });
			}
		};

	const renameThread = (threadId: string, title: string) =>
		client.mutation(
			api.aiChat.threads.renameThread,
			{ threadId, title },
			{
				optimisticUpdate: updateThreadLists((threads) =>
					threads.map((thread) => (thread._id === threadId ? { ...thread, title } : thread))
				)
			}
		);

	async function deleteThread(threadId: string) {
		// The open chat's page reads the thread, so it leaves before the thread does.
		if (page.url.searchParams.get('thread') === threadId) {
			await goto(resolve(newChatUrl), { replace: true });
		}
		await client.mutation(
			api.aiChat.threads.deleteThread,
			{ threadId },
			{
				optimisticUpdate: updateThreadLists((threads) =>
					threads.filter((thread) => thread._id !== threadId)
				)
			}
		);
	}

	let ensureWarmInFlight = $state(false);
	let ensureWarmBlocked = $state(false);
	let ensureWarmUnblockTimer: ReturnType<typeof setTimeout> | undefined;

	$effect(() => {
		if (warmThreadQuery.data === null && !ensureWarmInFlight && !ensureWarmBlocked && viewer) {
			ensureWarmInFlight = true;
			client
				.mutation(api.aiChat.threads.getOrCreateWarmThread, {})
				.catch((error) => {
					console.error('[app] Failed to ensure warm thread:', error);
					ensureWarmBlocked = true;
					const retryAfter =
						error instanceof ConvexError
							? ((error.data as { retryAfter?: number })?.retryAfter ?? 60000)
							: 60000;
					ensureWarmUnblockTimer = setTimeout(() => {
						ensureWarmBlocked = false;
					}, retryAfter);
				})
				.finally(() => {
					ensureWarmInFlight = false;
				});
		}
	});

	onDestroy(() => clearTimeout(ensureWarmUnblockTimer));

	// Chat pages need fullControl (manage own scroll containers)
	const fullControl = $derived(
		page.url.pathname.includes('/app/ai-chat') || page.url.pathname.includes('/app/community-chat')
	);

	// Keyboard shortcuts for sidebar navigation (⌃⇧1-2, ⌘., ⌘,)
	function handleKeydown(e: KeyboardEvent) {
		const target = e.target as HTMLElement;
		if (target.closest('input, textarea, [contenteditable]')) return;

		let url: string | undefined;

		// Ctrl+Shift+number for sidebar nav (avoids macOS ⌘⇧3/4 screenshot conflict)
		if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
			const shiftRoutes: Record<string, string> = {
				Digit1: localizedHref('/app/community-chat'),
				Digit2: newChatUrl
			};
			url = shiftRoutes[e.code];
		} else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
			const plainRoutes: Record<string, string> = {
				'.': localizedHref('/admin'),
				',': localizedHref('/app/settings')
			};
			url = plainRoutes[e.key];
		}

		if (!url) return;

		e.preventDefault();
		goto(resolve(url)).then(() => {
			tick().then(() => document.querySelector<HTMLTextAreaElement>('textarea')?.focus());
		});
	}

	// Generate sidebar config based on current page state
	const sidebarConfig = $derived(
		getAppSidebarConfig(
			{ pathname: page.url.pathname, search: page.url.search, lang: page.params.lang },
			viewer?.role,
			aiChatThreads,
			warmThreadId,
			$t('ai_chat.thread.no_messages')
		)
	);

	// Thread sub-items passed as separate prop to avoid snippet re-render
	// destroying autoAnimate DOM nodes (see authenticated-sidebar.svelte)
	const threadSubItems: NavSubItem[] = $derived(
		sidebarConfig.navItems.find((i) => i.collapsible)?.subItems ?? []
	);
</script>

<svelte:document onkeydown={handleKeydown} />

{#snippet tourBridge({ sidebarElement }: ShellTourBridge)}
	<TourBridge tour={appTour} {sidebarElement} viewerId={viewer?._id} />
{/snippet}

<SupportTicketMigrationBootstrap />
<UpgradeReturn />

<AuthenticatedLayout
	{sidebarConfig}
	user={viewer
		? {
				name: viewer.name ?? 'User',
				email: viewer.email ?? '',
				image: viewer.image ?? undefined,
				role: viewer.role ?? 'user'
			}
		: undefined}
	routePrefix="app"
	rootLabel="App"
	{fullControl}
	{threadSubItems}
	threadsHasMore={aiChatThreadsHasMore}
	onLoadMoreThreads={loadMoreThreads}
	onRenameThread={renameThread}
	onDeleteThread={deleteThread}
	sidebarOpen={data.sidebarOpen}
	tour={shellTour}
>
	{@render children?.()}
</AuthenticatedLayout>

<ConfirmDialog />
