<script lang="ts">
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { useQuery, useConvexClient } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import { ConvexError } from 'convex/values';
	import { useCustomer } from '@stickerdaniel/convex-autumn-svelte/sveltekit';
	import { getTranslate } from '@tolgee/svelte';
	import { watch } from 'runed';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import ThreadChat from './thread-chat.svelte';
	import { aiChatComposer } from './ai-chat-composer.ts';
	import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
	import { useBillingCheckout } from '#lib/components/billing/index.js';

	const { t } = getTranslate();

	let { data } = $props();

	const client = useConvexClient();

	// Auth
	const viewer = useQuery(api.users.viewer, {}, () => ({ initialData: data.viewer ?? undefined }));

	// Pro check
	const autumn = useCustomer();
	const billingCheckout = useBillingCheckout();
	const servedCapabilities = $derived(data.capabilitiesResolved ? data.capabilities : undefined);
	const capabilityQuery = useQuery(api.capabilities.getUsability, {}, () => ({
		initialData: servedCapabilities
	}));
	const capabilities = $derived(capabilityQuery.data ?? servedCapabilities);
	const billingUsable = $derived(capabilities?.billing.usable === true);
	const aiUsable = $derived(capabilities?.ai.usable === true);
	const localE2EAiChat = $derived(data.localE2E?.aiChat === true);
	const aiChatUsable = $derived((billingUsable && aiUsable) || localE2EAiChat);
	const isPro = $derived(autumn.customer?.products?.some((p) => p.id === 'pro') ?? false);
	const aiChatFeature = $derived(autumn.customer?.features?.ai_chat_messages);
	const remainingMessages = $derived(aiChatFeature?.balance ?? 0);
	const hasMessagesAvailable = $derived(
		aiChatUsable && (autumn.customer === null || remainingMessages > 0)
	);
	const totalMessages = $derived(
		aiChatFeature?.included_usage === 'inf'
			? Infinity
			: typeof aiChatFeature?.included_usage === 'number'
				? aiChatFeature.included_usage
				: 0
	);

	// Outlives ThreadChat, which unmounts while a thread is being resolved, and
	// this page, so a send still open when the page is left settles into the
	// next visit. A session that ends while the page stays open (signed out in
	// another tab) empties it in place, and ThreadChat remounts on it below.
	const composer = aiChatComposer();

	// Thread from URL param
	const urlThreadId = $derived(page.url.searchParams.get('thread') ?? '');

	// A URL outlives its thread: the Back button, a bookmark and another tab can all show a chat
	// that was deleted. It gets a new chat, like a URL without a thread.
	let goneThreadId = $state<string>();
	const threadId = $derived(urlThreadId === goneThreadId ? '' : urlThreadId);

	// Fallback: if navigated to /ai-chat without ?thread= (e.g. direct URL, or the
	// sidebar's unconditional link before a thread exists), get a warm thread.
	// ThreadChat stays unmounted below while this is in flight, since ChatInput
	// has no createThread configured and would otherwise let the user send before
	// there is a thread to send into.
	let resolvingThread = $state(false);
	let resolveThreadBlocked = $state(false);
	let resolveThreadUnblockTimer: ReturnType<typeof setTimeout> | undefined;
	// Bumped on every resolution attempt so a stale .then/.catch from an attempt
	// the user has since navigated away from (e.g. picked an existing thread from
	// the sidebar while this was pending) cannot overwrite the newer thread param.
	let resolveGeneration = 0;

	$effect(() => {
		if (!threadId && !resolvingThread && !resolveThreadBlocked && viewer.data && aiChatUsable) {
			resolvingThread = true;
			const generation = ++resolveGeneration;
			const gone = goneThreadId === urlThreadId ? goneThreadId : undefined;
			client
				.mutation(api.aiChat.threads.getOrCreateWarmThread, {})
				.then((result) => {
					if (generation !== resolveGeneration || threadId) return;
					if (gone) composer.replaceThread(gone, result.threadId);
					const url = new URL(page.url.href);
					url.searchParams.set('thread', result.threadId);
					return goto(resolve(url.pathname + url.search), { reset: false, replace: true });
				})
				.catch((err) => {
					if (generation !== resolveGeneration) return;
					// Back off instead of retrying at network pace: the effect re-runs
					// when resolvingThread resets while threadId is still empty, so a
					// deterministic failure (e.g. thread-create rate limit) would loop.
					console.error('[AIChat.resolveWarmThread] Failed');
					resolveThreadBlocked = true;
					const retryAfter =
						err instanceof ConvexError
							? ((err.data as { retryAfter?: number })?.retryAfter ?? 60000)
							: 60000;
					resolveThreadUnblockTimer = setTimeout(() => {
						resolveThreadBlocked = false;
					}, retryAfter);
				})
				.finally(() => {
					if (generation === resolveGeneration) resolvingThread = false;
				});
		}
	});

	onDestroy(() => clearTimeout(resolveThreadUnblockTimer));

	watch(
		() => capabilities !== undefined && data.capabilitiesResolved === false,
		(missedOnServer) => {
			if (missedOnServer) void invalidate('app:auth');
		}
	);

	async function handleUpgrade() {
		haptic.trigger('light');
		const successUrl = new URL(page.url.href);
		successUrl.searchParams.delete('thread');
		successUrl.searchParams.set('upgraded', 'true');
		await billingCheckout.start({ productId: 'pro', successUrl: successUrl.href });
	}
</script>

<SEOHead
	title={$t('meta.app.ai_chat.title')}
	description={$t('meta.app.ai_chat.description')}
	noindex
/>

{#if viewer.data}
	<div class="flex h-full flex-col">
		{#if capabilities && !aiChatUsable}
			<div class="flex h-full items-center justify-center px-6 text-center" role="status">
				<p class="text-sm text-muted-foreground">
					{$t(aiUsable ? 'capabilities.billing_unavailable' : 'capabilities.ai_unavailable')}
				</p>
			</div>
		{:else if aiChatUsable && threadId}
			{#key composer.session}
				<ThreadChat
					{threadId}
					{isPro}
					{hasMessagesAvailable}
					{remainingMessages}
					{totalMessages}
					onUpgrade={handleUpgrade}
					isUpgrading={billingCheckout.isLoading}
					onMessageSent={() => autumn.refetch()}
					onThreadGone={(gone) => (goneThreadId = gone)}
					{composer}
				/>
			{/key}
		{:else}
			<!-- The server could not ask for the capabilities, or direct navigation without
			     ?thread= is resolving a warm thread above.
			     ChatInput has no createThread configured, so it must not mount (and
			     accept a send) until threadId exists. -->
			<div class="flex h-full items-center justify-center" role="status">
				<LoaderCircleIcon class="size-5 text-muted-foreground motion-safe:animate-spin" />
				<span class="sr-only">{$t('aria.loading')}</span>
			</div>
		{/if}
	</div>
{/if}
