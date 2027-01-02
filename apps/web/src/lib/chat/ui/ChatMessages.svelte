<script lang="ts">
	import type { Snippet } from 'svelte';
	import { fly } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { getTranslate } from '@tolgee/svelte';
	import {
		ChatContainerRoot,
		ChatContainerContent,
		ChatContainerScrollAnchor,
		ChatContainerContext
	} from '#lib/components/prompt-kit/chat-container/index.js';
	import { ScrollButton } from '#lib/components/prompt-kit/scroll-button/index.js';
	import ProgressiveBlur from '#blocks/magic/ProgressiveBlur.svelte';
	import { getChatUIContext } from './chat-context.svelte.ts';
	import { isHandoffAnchor } from './handoff-anchor.js';
	import ChatMessage, { type ReplyActionHandlers } from './ChatMessage.svelte';
	import { toChatRows, type ChatRow } from './streaming-display.js';
	import type { DisplayMessage, Attachment } from '@repo/backend/shared/chat/core/types.ts';
	import { mode } from '@repo/ui/src/theme.svelte.ts';
	import { watch } from 'runed';

	/**
	 * File metadata for dimension lookup
	 * Map of URL -> { width, height }
	 */
	type FileMetadataMap = Record<string, { width?: number; height?: number }>;

	const { t } = getTranslate();

	let {
		emptyState,
		extractAttachments,
		fileMetadata = {},
		showEmailPrompt = false,
		currentEmail = '',
		isEmailPending = false,
		defaultEmail = '',
		onSubmitEmail,
		messageFooter,
		replyActions,
		perspective = 'customer',
		authorHeadingLevel = 4,
		class: className = ''
	}: {
		/** Custom empty state content */
		emptyState?: Snippet;
		/** Function to extract attachments from a message */
		extractAttachments?: (message: DisplayMessage, metadata?: FileMetadataMap) => Attachment[];
		/** File metadata for dimension lookup (URL -> dimensions) */
		fileMetadata?: FileMetadataMap;
		/** Whether to show email prompt in handoff message */
		showEmailPrompt?: boolean;
		/** Currently saved notification email */
		currentEmail?: string;
		/** True while email mutation is in flight (green check hidden until confirmed) */
		isEmailPending?: boolean;
		/** Default email (from logged-in user) */
		defaultEmail?: string;
		/** Callback when email is submitted */
		onSubmitEmail?: (email: string) => Promise<void>;
		/** Rendered below each bubble, inside the column that carries its alignment */
		messageFooter?: Snippet<[DisplayMessage]>;
		/** Puts Copy below AI replies, and Try again below the last one when it failed or was stopped */
		replyActions?: ReplyActionHandlers;
		/** Who reads the thread; the admin support view passes 'staff' */
		perspective?: 'customer' | 'staff';
		/**
		 * Level of each message's hidden author heading: one below the host's heading
		 * above the list (h3 thread titles in the support hosts, hence the default).
		 */
		authorHeadingLevel?: 2 | 3 | 4;
		/** Additional CSS classes */
		class?: string;
	} = $props();

	const ctx = getChatUIContext();
	const chatCtx = new ChatContainerContext();
	const rows = $derived(toChatRows(ctx.displayMessages, ctx.core.isAwaitingReply));

	// A surface can show another thread without remounting this list. The next
	// thread opens at its bottom and follows, whatever the reader did in the
	// last one. A new conversation receiving its first id is the same thread.
	watch(
		() => ctx.core.threadId,
		(threadId, previous) => {
			if (previous && threadId !== previous) chatCtx.resetConversation();
		}
	);

	// Resolve the actual background color from the nearest ancestor for the bottom gradient
	let wrapperEl: HTMLDivElement | undefined = $state();
	let resolvedBg = $state('');

	$effect(() => {
		if (!wrapperEl) return;
		// Re-run when the color mode changes so the gradient matches the new theme background
		void mode.current;
		// Defer style read until the browser has applied the new theme class
		const rafId = requestAnimationFrame(() => {
			// Walk up to find the first ancestor with a non-transparent background
			let el: HTMLElement | null = wrapperEl!;
			while (el) {
				const bg = getComputedStyle(el).backgroundColor;
				if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
					resolvedBg = bg;
					return;
				}
				el = el.parentElement;
			}
		});
		return () => cancelAnimationFrame(rafId);
	});

	// Handoff message text to detect - use the same translation as backend
	const HANDOFF_MESSAGE = $derived($t('backend.support.handoff.response').split('.')[0] + '.');

	/**
	 * Get the "sender type" for a message to determine grouping
	 * Returns: 'user' | 'admin' | 'ai'
	 */
	function getSenderType(message: DisplayMessage): 'user' | 'admin' | 'ai' {
		if (message.role === 'user') return 'user';
		if (message.metadata?.provider === 'human') return 'admin';
		return 'ai';
	}

	/**
	 * Check if a message is the first in its group (different sender than previous)
	 */
	function isFirstInGroup(index: number, rows: ChatRow[]): boolean {
		if (index === 0) return true;
		const currentSender = getSenderType(rows[index]!.message);
		const previousSender = getSenderType(rows[index - 1]!.message);
		return currentSender !== previousSender;
	}

	// Default attachment extraction if not provided
	function defaultExtractAttachments(
		msg: DisplayMessage,
		metadata?: FileMetadataMap
	): Attachment[] {
		// 1. Optimistic attachments
		if (msg.localAttachments && msg.localAttachments.length > 0) {
			return msg.localAttachments;
		}

		const attachments: Attachment[] = [];

		// 2. Real message content
		const content = msg.parts || msg.message?.content;

		if (Array.isArray(content)) {
			for (const part of content) {
				if (part.type === 'file') {
					const url = part.url || (typeof part.data === 'string' ? part.data : null);

					if (url) {
						const isImage =
							part.mediaType?.startsWith('image/') || part.mimeType?.startsWith('image/');

						// Get dimensions from metadata (keyed by URL since UIMessage parts don't have fileId)
						const dims = metadata?.[url];

						if (isImage) {
							attachments.push({
								type: 'image' as const,
								url: url,
								filename: part.filename || $t('chat.attachment.image_fallback'),
								width: dims?.width ?? part.width,
								height: dims?.height ?? part.height
							});
						} else {
							attachments.push({
								type: 'remote-file' as const,
								url: url,
								filename: part.filename || $t('chat.attachment.file_fallback'),
								contentType: part.mediaType || part.mimeType,
								width: dims?.width ?? part.width,
								height: dims?.height ?? part.height
							});
						}
					}
				}
			}
		}

		return attachments;
	}

	let getAttachments = $derived(
		extractAttachments
			? (msg: DisplayMessage) => extractAttachments(msg, fileMetadata)
			: (msg: DisplayMessage) => defaultExtractAttachments(msg, fileMetadata)
	);

	// Arm per-message enter animations one frame after the initial batch has
	// rendered, so loading a thread's history doesn't replay an intro for
	// every message. messagesFade resets on thread navigation, which re-arms.
	let animateNewMessages = $state(false);
	$effect(() => {
		if (!ctx.messagesFade.hasLoadedOnce) {
			animateNewMessages = false;
			return;
		}
		const raf = requestAnimationFrame(() => (animateNewMessages = true));
		return () => cancelAnimationFrame(raf);
	});

	function messageEnterDuration(message: DisplayMessage): number {
		if (!animateNewMessages || prefersReducedMotion.current) return 0;
		// A confirmed row replaces its optimistic twin under a new key; skip
		// that remount so an own send animates once, on the optimistic append.
		if (message.role === 'user' && !message.metadata?.optimistic) return 0;
		return 200;
	}
</script>

<div bind:this={wrapperEl} class="relative h-full {className}">
	<ChatContainerRoot ctx={chatCtx} class="h-full">
		<ChatContainerContent>
			{#if ctx.displayMessages.length === 0}
				<!-- Empty state -->
				{#if emptyState}
					{@render emptyState()}
				{/if}
			{:else}
				<!-- Messages list with fade-in animation on first load -->
				<!-- data-tolgee-restricted: user/AI text contains ZWNJ/ZWJ (Arabic, Hindi, etc.)
				     which triggers Tolgee InvisibleObserver infinite loops (tolgee/tolgee-js#3475) -->
				<div
					data-tolgee-restricted
					class="mx-auto w-full max-w-3xl px-8 py-20 {ctx.messagesFade.animationClass}"
				>
					{#key ctx.displayedConversation}
						{#each rows as { key, message }, index (key)}
							<div in:fly={{ y: 8, duration: messageEnterDuration(message) }}>
								<ChatMessage
									{message}
									{perspective}
									{authorHeadingLevel}
									attachments={getAttachments(message)}
									isFirstInGroup={isFirstInGroup(index, rows)}
									isHandoffMessage={isHandoffAnchor(message, HANDOFF_MESSAGE)}
									{showEmailPrompt}
									{currentEmail}
									{isEmailPending}
									{defaultEmail}
									{onSubmitEmail}
									{messageFooter}
									{replyActions}
								/>
							</div>
						{/each}
					{/key}
				</div>
			{/if}

			<!-- Scroll anchor for auto-scroll functionality -->
			<ChatContainerScrollAnchor />
		</ChatContainerContent>
	</ChatContainerRoot>

	<!-- Scroll button: right-aligned in narrow views, centered when content is max-w constrained.
	     The wrapper owns placement and the centering shift, so ScrollButton keeps its own
	     translate and scale motion; it sizes to the button and passes pointer events through. -->
	<div class="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-16 w-full">
		<div
			class="absolute right-9 bottom-6 z-20 flex @min-3xl/main:right-auto @min-3xl/main:left-1/2 @min-3xl/main:-translate-x-1/2"
		>
			<ScrollButton
				isAtBottom={chatCtx.isAtBottom}
				onScrollToBottom={() => chatCtx.scrollToBottom()}
			/>
		</div>
	</div>

	<!-- Blur pinned to chat viewport bottom, inset to avoid the scrollbar -->
	{#if ctx.displayMessages.length > 0}
		<div
			class="pointer-events-none absolute right-[calc(var(--scrollbar-w,0px)+0.25rem)] bottom-0 left-0 z-10 h-20 md:right-[calc(var(--scrollbar-w,0px)+0.75rem)]"
		>
			<ProgressiveBlur class="absolute inset-0" direction="bottom" blurIntensity={1} />
			<!-- Gradient overlay: fades from transparent to parent background over the tucked-under portion -->
			{#if resolvedBg}
				<div
					class="absolute inset-x-0 bottom-0 h-4 bg-(image:--fade)"
					style:--fade="linear-gradient(to bottom, transparent, {resolvedBg})"
				></div>
			{/if}
		</div>
	{/if}
</div>
