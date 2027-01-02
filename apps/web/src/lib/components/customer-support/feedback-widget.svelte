<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { authClient } from '#lib/auth-client.js';
	import { isVisitor } from '@repo/backend/confect/utils/visitor.ts';
	import { watch } from 'runed';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import { supportContext } from './support-context.svelte.ts';
	import { lockscroll } from '@svelte-put/lockscroll';
	import { IsMobile } from '@repo/ui/src/hooks/is-mobile.svelte.ts';
	import { toast } from 'svelte-sonner';
	import { ConvexError } from 'convex/values';
	import { getTranslate } from '@tolgee/svelte';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { slide } from 'svelte/transition';
	import { quintOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { MediaQuery } from 'svelte/reactivity';
	import { getChatSessionEpoch } from '#lib/chat/core/chat-persisted-state.ts';
	import { claim } from '#lib/interruptions.svelte.ts';

	// Import new chat components
	import { ChatRoot, ChatMessages, ChatInput, type ChatUIContext } from '#lib/chat/index.js';

	// Import thread navigation components
	import ThreadsOverview from './threads-overview.svelte';
	import BotIcon from '@lucide/svelte/icons/bot';
	import MessagesSquareIcon from '@lucide/svelte/icons/messages-square';
	import UsersRoundIcon from '@lucide/svelte/icons/users-round';
	import { SlidingPanel } from '@repo/ui/src/components/ui/sliding-panel/index.ts';
	import { SlidingHeader } from './sliding-header/index.js';

	const { t } = getTranslate();

	let {
		isScreenshotMode = $bindable(false),
		chatUIContext,
		onClose
	}: {
		isScreenshotMode?: boolean;
		chatUIContext: ChatUIContext;
		onClose?: () => void;
	} = $props();

	// Session email recovers via cookies on prerendered pages, unlike
	// page.data.viewer which is frozen at build time (prerendering
	// constraints in AGENTS.md)
	let sessionEmail = $state('');
	$effect(() => {
		return authClient.useSession().subscribe((s) => {
			const user = s.data?.user;
			sessionEmail = user && !isVisitor(user) ? user.email : '';
		});
	});

	const support = supportContext.get();
	const { navigation, conversation, handoff, notifications } = support;

	// Derive agent name from context with fallback
	const agentName = $derived(conversation.currentAgentName || 'Kai');

	// Whether the team is the counterpart, which is exactly the inverse of the
	// conversation's send lock. Taken from there rather than recomputed, because two
	// spellings of the same condition are free to drift apart, and the composer
	// then blocks a send the widget has already offered.
	const isHumanOnly = $derived(!conversation.awaitsAgentReply);

	// Derive chat panel open state
	const isChatOpen = $derived(navigation.currentView !== 'overview');

	// Skip animation when loading thread from URL (show instantly)
	const panelDuration = $derived(navigation.skipAnimation ? 0 : 300);

	$effect(() => {
		if (navigation.skipAnimation && isChatOpen) {
			requestAnimationFrame(() => {
				setTimeout(() => {
					navigation.skipAnimation = false;
				});
			});
		}
	});

	// Get Convex client
	const client = useConvexClient();

	// Query thread status (for handoff state)
	const threadQuery = useQuery(api.support.threads.getThread, () =>
		conversation.threadId ? { threadId: conversation.threadId } : 'skip'
	);

	// Keep the list preview while loading, then follow the live assignment, including removal.
	const assignedAdmin = $derived(
		threadQuery.data === undefined ? conversation.assignedAdmin : threadQuery.data?.assignedAdmin
	);

	// Sync handoff status and notification email to context when thread data loads
	// Only sync from query if not already set locally (prevents race conditions)
	$effect(() => {
		if (threadQuery.data) {
			// Sync handoff status if not already handed off locally
			if (!conversation.isHandedOff && threadQuery.data.isHandedOff) {
				conversation.setHandedOff(threadQuery.data.isHandedOff);
			}
			// Always sync notificationEmail from query (source of truth, includes optimistic updates)
			conversation.setNotificationEmail(threadQuery.data.notificationEmail ?? null);
		}
	});

	const hasLoadedLatestHumanReply = $derived.by(() => {
		const messageId = threadQuery.data?.lastAdminReplyMessageId;
		if (!messageId) return false;

		return chatUIContext.displayMessages.some(
			(message) =>
				message.id === messageId &&
				message.role === 'assistant' &&
				message.metadata?.provider === 'human'
		);
	});

	let markingReplyMessageId: string | null = null;

	async function markVisibleReplyRead() {
		const threadId = conversation.threadId;
		const lastAdminReplyMessageId = threadQuery.data?.lastAdminReplyMessageId;

		if (
			!isChatOpen ||
			!hasLoadedLatestHumanReply ||
			document.visibilityState !== 'visible' ||
			!threadId ||
			!lastAdminReplyMessageId ||
			threadQuery.data?.hasUnreadAdminReply !== true ||
			markingReplyMessageId === lastAdminReplyMessageId
		) {
			return;
		}

		markingReplyMessageId = lastAdminReplyMessageId;
		try {
			await client.mutation(api.support.readState.markThreadRead, {
				threadId,
				readThroughMessageId: lastAdminReplyMessageId
			});
		} catch {
			console.warn('[FeedbackWidget.markReplyRead] Failed');
		} finally {
			if (markingReplyMessageId === lastAdminReplyMessageId) markingReplyMessageId = null;
		}
	}

	watch(
		() =>
			[
				isChatOpen,
				hasLoadedLatestHumanReply,
				conversation.threadId,
				threadQuery.data?.lastAdminReplyMessageId,
				threadQuery.data?.hasUnreadAdminReply,
				conversation.userId
			] as const,
		() => void markVisibleReplyRead()
	);

	// Drop the files of the conversation the widget leaves. Runs before the chat
	// shows the new thread, which brings back its own stored files, such as those
	// of a send refused while it was not on screen. A conversation that receives
	// its id keeps its files, and a conversation without one starts empty.
	watch.pre(
		() => [conversation.conversation, conversation.threadId] as const,
		([currentConversation, currentThreadId], previous) => {
			const [previousConversation, previousThreadId] = previous ?? [undefined, undefined];
			const conversationChanged = currentConversation !== previousConversation;
			if (!conversationChanged && previousThreadId === null && currentThreadId !== null) return;

			if (previousConversation && conversationChanged) {
				chatUIContext.discardAttachments(previousConversation);
			}
			if (currentThreadId === null && (conversationChanged || !conversation.isNewConversation)) {
				chatUIContext.discardAttachments(currentConversation);
			}
		}
	);

	// Handle handoff request
	async function handleRequestHandoff() {
		const outcome = await handoff.request(client);
		if (outcome.kind === 'stale') return;
		if (outcome.kind !== 'applied') {
			haptic.trigger('error');
			toast.error($t('support.widget.error.handoff_failed'));
		}
	}

	// Handle email notification submission
	async function handleSubmitEmail(email: string) {
		const outcome = await notifications.setEmail(client, email);
		if (outcome.kind === 'stale') return;
		if (outcome.kind !== 'saved') {
			throw new Error(outcome.kind === 'missing_thread' ? outcome.kind : outcome.code);
		}
	}

	const isMobile = new IsMobile();

	// The chat fills the screen below 48rem. From there its panel (25.625rem) and the consent
	// banner (24rem) stand side by side only once their margins and a scrollbar fit too.
	const leavesNoRoomBeside = new MediaQuery('width < 54rem');
	claim('support', () => (leavesNoRoomBeside.current ? 'show' : 'none'));

	// API configuration for ChatRoot
	const chatApi = {
		listMessages: api.support.messages.listMessages
	};

	// Extract all file URLs from current messages for metadata query
	// Note: UIMessage file parts don't have fileId, only url
	const fileUrls = $derived.by(() => {
		const urls: string[] = [];
		for (const msg of chatUIContext.displayMessages) {
			const content = msg.parts || msg.message?.content;
			if (Array.isArray(content)) {
				for (const part of content) {
					if (part.type === 'file') {
						const url = part.url || (typeof part.data === 'string' ? part.data : null);
						if (url) urls.push(url);
					}
				}
			}
		}
		return [...new Set(urls)].slice(0, 100);
	});

	// Query file metadata for dimensions by URL (extracts storageId server-side)
	const fileMetadataQuery = useQuery(api.support.messages.getFileMetadataBatch, () =>
		fileUrls.length > 0 ? { urls: fileUrls } : 'skip'
	);

	// Derive file metadata map from query (keyed by URL)
	const fileMetadata = $derived(fileMetadataQuery.data ?? {});

	function handleScreenshot() {
		isScreenshotMode = true;
	}

	// Suggestions for empty state
	const suggestions = $derived([
		{
			text: $t('support.suggestion.feature_request_text'),
			label: $t('support.suggestion.feature_request_label')
		},
		{
			text: $t('support.suggestion.question_text'),
			label: $t('support.suggestion.question_label')
		},
		{
			text: $t('support.suggestion.bug_report_text'),
			label: $t('support.suggestion.bug_report_label')
		},
		{ text: $t('support.suggestion.help_text'), label: $t('support.suggestion.help_label') }
	]);

	// Auto-clear rate limit when it expires.
	// Uses a plain setTimeout (not runed's useDebounce): calling a useDebounce
	// function inside an $effect makes the effect track the debouncer's internal
	// reactive state and re-run in an `effect_update_depth_exceeded` loop. See #402
	// regression (same fix applied to the avatar preload fallback in threads-overview).
	$effect(() => {
		const until = conversation.rateLimitedUntil;
		if (!until) return;

		const delay = until - Date.now();
		if (delay <= 0) {
			conversation.clearRateLimit();
			return;
		}

		const timer = setTimeout(() => conversation.clearRateLimit(), delay);
		return () => clearTimeout(timer);
	});

	// Derive title icon based on handoff state
	const titleIcon = $derived.by(() => {
		if (!isHumanOnly) return BotIcon;
		if (!assignedAdmin?.image) return UsersRoundIcon;
		return undefined;
	});
</script>

<svelte:document onvisibilitychange={markVisibleReplyRead} />
<svelte:body use:lockscroll={isMobile.current} />

<!-- Feedback widget container -->
<div
	data-support-window
	class="fixed top-(--top-notices-height,0px) right-0 bottom-0 z-1 flex w-full origin-bottom flex-col overflow-hidden bg-secondary shadow-xl ease-out motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:slide-in-from-bottom-4 md:relative md:top-auto md:h-175 md:max-h-[calc(var(--screen-height)-3rem-0.75rem-1.25rem-1.25rem)] md:w-102.5 md:origin-bottom-right md:rounded-3xl"
>
	<!-- Animated header with sliding icon and title -->
	<SlidingHeader
		skipTransition={navigation.skipAnimation}
		isBackView={navigation.currentView !== 'overview'}
		defaultIcon={MessagesSquareIcon}
		defaultTitle={$t('support.widget.header.messages')}
		backTitle={isHumanOnly ? assignedAdmin?.name || $t('support.header.support_team') : agentName}
		backSubtitle={isHumanOnly
			? $t('support.widget.header.with_team')
			: $t('support.widget.header.bot_response')}
		{titleIcon}
		titleImage={isHumanOnly ? assignedAdmin?.image : undefined}
		onBackClick={() => support.goBack()}
		onCloseClick={onClose}
	/>

	<!-- Content area - relative container for both views -->
	<div class="relative min-h-0 flex-1">
		<!-- Thread Overview - always mounted to keep useQuery subscribed -->
		<ThreadsOverview />

		<!-- Chat sheet - slides in from right like iOS/Android navigation -->
		<SlidingPanel open={isChatOpen} duration={panelDuration} surface="secondary">
			<ChatRoot
				threadId={conversation.threadId}
				api={chatApi}
				externalCore={conversation}
				externalUIContext={chatUIContext}
			>
				<!-- Messages container -->
				<div class="relative min-h-0 w-full flex-1">
					<ChatMessages
						{fileMetadata}
						showEmailPrompt={isHumanOnly}
						currentEmail={conversation.notificationEmail ?? ''}
						isEmailPending={notifications.isPending}
						defaultEmail={sessionEmail}
						onSubmitEmail={handleSubmitEmail}
					/>
				</div>

				<!-- Input area -->
				<ChatInput
					class="relative z-20 mx-4 -translate-y-4 p-0"
					{suggestions}
					placeholder={$t('support.widget.input.placeholder')}
					placeholderNoSuggestions={$t('support.widget.input.placeholder_no_suggestions')}
					showCameraButton={true}
					showFileButton={true}
					showHandoffButton={true}
					{isHumanOnly}
					isRateLimited={conversation.isRateLimited}
					onScreenshot={handleScreenshot}
					onRequestHandoff={handleRequestHandoff}
					onSend={async (prompt) => {
						if (!prompt?.trim()) return;
						// In AI mode, block while processing (sending, awaiting stream, or streaming)
						// In handed-off mode, allow fire-and-forget like admin view
						if (!isHumanOnly && chatUIContext.isProcessing) return;

						const sessionEpoch = getChatSessionEpoch();
						const threadGeneration = conversation.threadGeneration;
						const operationRevision = conversation.currentOperationRevision;
						const fileIds = chatUIContext.uploadedFileIds;
						const attachments = [...chatUIContext.attachments];
						try {
							await conversation.sendMessage(client, prompt, {
								fileIds,
								attachments
							});
						} catch (error) {
							if (
								!conversation.isSendOperationCurrent(
									sessionEpoch,
									threadGeneration,
									operationRevision
								)
							) {
								throw error;
							}
							console.error('[FeedbackWidget.send] Failed');

							// Handle rate limit errors with user-friendly toast
							if (error instanceof ConvexError) {
								const data = error.data as { code?: string; retryAfter?: number } | undefined;
								if (data?.code === 'RATE_LIMITED') {
									const retryAfter = data.retryAfter || 60000;
									const seconds = Math.ceil(retryAfter / 1000);
									conversation.setRateLimited(retryAfter);
									haptic.trigger('error');
									toast.error($t('support.widget.error.rate_limit', { seconds }));
								} else {
									haptic.trigger('error');
									toast.error($t('support.widget.error.send_failed'));
								}
							} else {
								haptic.trigger('error');
								toast.error($t('support.widget.error.send_failed'));
							}

							// Rethrow so ChatInput restores its captured composer state.
							throw error;
						}
					}}
				/>

				{#if !isHumanOnly}
					<!-- EU AI Act Art. 50(1): the widget is the second entry point into
						 the same AI thread, so it carries the same disclosure. Dropped
						 once a human takes over the thread; the slide collapses its
						 height so the composer settles instead of jumping. -->
					<p
						transition:slide={{
							duration: prefersReducedMotion.current ? 0 : 200,
							easing: quintOut
						}}
						class="pointer-events-none -mt-2 px-4 pb-2 text-center text-xs text-balance text-muted-foreground"
					>
						{$t('support.chatbar.disclosure')}
					</p>
				{/if}
			</ChatRoot>
		</SlidingPanel>
	</div>
</div>

<style>
	/* iOS Safari cuts fixed elements at the bottom of the layout viewport. Only the document itself
	   shows in the strip between that edge and the open keyboard. */
	@media (width < 48rem) {
		:global(body:has([data-support-window])) {
			position: relative;
			background-color: var(--secondary);
		}

		:global(body:has([data-support-window])::after) {
			position: absolute;
			inset: 0;
			z-index: 30;
			background-color: inherit;
			content: '';
		}
	}

	@media (width < 48rem) and (prefers-reduced-motion: no-preference) {
		:global(body:has([data-support-window])::after) {
			animation: fade-in 200ms ease-out;
		}
	}
</style>
