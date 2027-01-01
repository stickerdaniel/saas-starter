<script lang="ts" module>
	export type ReplyActionHandlers = {
		/** Generates the last reply again; left out, a reply offers no Try again */
		retry?: () => void;
	};
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Message } from '#lib/components/prompt-kit/message/index.js';
	import { Response, streamingTextAnimation } from '#lib/components/ai-elements/response/index.js';
	import * as Trace from '@repo/ui/src/components/ui/trace/index.ts';
	import ChatAttachments from './ChatAttachments.svelte';
	import ChatReasoning from './ChatReasoning.svelte';
	import ChatTool from './ChatTool.svelte';
	import MessageBubble from './MessageBubble.svelte';
	import InlineEmailPrompt from './InlineEmailPrompt.svelte';
	import ReplyActions from './ReplyActions.svelte';
	import { getChatUIContext } from './chat-context.svelte.ts';
	import {
		deriveOrderedParts,
		groupTraces,
		LEADING_REASONING_KEY,
		type OrderedPart
	} from './ordered-parts.js';
	import { type DisplayMessage, type Attachment } from '@repo/backend/shared/chat/core/types.ts';
	import {
		AI_CHAT_GENERATION_FAILED_NOTICE,
		AI_CHAT_LIMIT_NOTICE,
		AI_CHAT_STOPPED_NOTICE
	} from '@repo/backend/confect/constants.ts';
	import { getMessageProviderFlags } from '../core/provider-metadata.js';
	import { getTranslate } from '@tolgee/svelte';
	import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
	import CircleStopIcon from '@lucide/svelte/icons/circle-stop';
	import LockIcon from '@lucide/svelte/icons/lock';

	const { t } = getTranslate();

	let {
		message,
		perspective = 'customer',
		authorHeadingLevel = 4,
		attachments = [],
		isFirstInGroup = true,
		isHandoffMessage = false,
		showEmailPrompt = false,
		currentEmail = '',
		isEmailPending = false,
		defaultEmail = '',
		onSubmitEmail,
		messageFooter,
		replyActions
	}: {
		/** The message to display */
		message: DisplayMessage;
		/** Who reads the thread: names the user "You" for customers, "Customer" for staff */
		perspective?: 'customer' | 'staff';
		/** Level of the hidden author heading, one below the host's own heading */
		authorHeadingLevel?: 2 | 3 | 4;
		/** Extracted attachments for this message */
		attachments?: Attachment[];
		/** Whether this is the first message in a group (different sender than previous) */
		isFirstInGroup?: boolean;
		/** Whether this is the handoff confirmation message */
		isHandoffMessage?: boolean;
		/** Whether to show email prompt (handed off) */
		showEmailPrompt?: boolean;
		/** Currently saved notification email */
		currentEmail?: string;
		/** True while email mutation is in flight (green check hidden until confirmed) */
		isEmailPending?: boolean;
		/** Default email (from logged-in user) */
		defaultEmail?: string;
		/** Callback when email is submitted */
		onSubmitEmail?: (email: string) => Promise<void>;
		/** Rendered below the bubble, inside the column that carries its alignment */
		messageFooter?: Snippet<[DisplayMessage]>;
		/** Puts Copy below AI replies, and Try again below the last one when it failed or was stopped */
		replyActions?: ReplyActionHandlers;
	} = $props();

	const ctx = getChatUIContext();

	const isUser = $derived(message.role === 'user');
	const providerFlags = $derived(getMessageProviderFlags(message.metadata));
	const isAdminMessage = $derived(providerFlags.isAdminMessage);
	const usesFilledBubble = $derived(isUser || isAdminMessage);
	const align = $derived(ctx.getAlignment(message.role));
	const isLimitNotice = $derived(providerFlags.systemNotice === AI_CHAT_LIMIT_NOTICE);
	const isGenerationFailedNotice = $derived(
		providerFlags.systemNotice === AI_CHAT_GENERATION_FAILED_NOTICE
	);
	const isStopped = $derived(providerFlags.systemNotice === AI_CHAT_STOPPED_NOTICE);
	const hasText = $derived(!!message.displayText.trim());
	const isLastMessage = $derived(ctx.lastMessage?.id === message.id);
	const isRunning = $derived(message.status === 'pending' || message.status === 'streaming');
	const onRetry = $derived(
		(isGenerationFailedNotice || isStopped) && isLastMessage && !ctx.isProcessing
			? replyActions?.retry
			: undefined
	);
	const authorKey = $derived(
		isUser
			? perspective === 'staff'
				? 'chat.author.customer'
				: 'chat.author.you'
			: isAdminMessage
				? 'chat.author.support_team'
				: 'chat.author.assistant'
	);
	function handleReasoningOpenChange(stateKey: string, open: boolean) {
		ctx.setReasoningOpen(stateKey, open);
		ctx.markUserToggled(stateKey);
	}

	// Fallback deriveds for messages without renderable parts (pending state, old messages)
	const showReasoningFallback = $derived(
		!isStopped &&
			(message.displayReasoning ||
				message.hasReasoningStream ||
				(message.status === 'pending' && !message.displayText))
	);
	const shimmerFallback = $derived(!!message.displayReasoning && !message.displayText);

	// Renderable parts in chronological order (step-start etc. are dropped)
	const orderedParts = $derived(deriveOrderedParts(message.parts, message.status));

	// The leading reasoning and its connecting placeholder share a stable Svelte key
	// (LEADING_REASONING_KEY), so the component instance survives the connecting -> thinking
	// transition without remounting; `${message.id}:${key}` is its open-state key.
	const renderItems: OrderedPart[] = $derived.by(() => {
		if (orderedParts.length > 0) return orderedParts;

		// No renderable parts yet: keep a single connecting indicator mounted, plus legacy text.
		const items: OrderedPart[] = [];
		if (showReasoningFallback) {
			items.push({
				kind: 'reasoning',
				text: message.displayReasoning,
				isStreaming: shimmerFallback,
				hasContent: !!message.displayReasoning,
				key: LEADING_REASONING_KEY
			});
		}
		if (message.displayText) {
			items.push({
				kind: 'text',
				text: message.displayText,
				isStreaming: message.status === 'pending' || message.status === 'streaming',
				key: 'text-0'
			});
		}
		return items;
	});

	const blocks = $derived(groupTraces(renderItems));
</script>

{#snippet notice(Icon: typeof CircleAlertIcon, text: string)}
	<div class="flex min-h-8 items-center gap-2 text-sm text-muted-foreground">
		<Icon class="size-4 shrink-0" aria-hidden="true" />
		<span>{text}</span>
	</div>
{/snippet}

{#snippet failedNotice()}
	{@render notice(CircleAlertIcon, $t('chat.notices.generation_failed'))}
{/snippet}

{#snippet stoppedNotice()}
	{@render notice(CircleStopIcon, $t('chat.notices.reply_stopped'))}
{/snippet}

<div
	class="group/message flex w-full flex-col gap-1 selectable {align === 'right'
		? 'items-end'
		: 'items-start'} {isFirstInGroup ? 'mt-8' : 'mt-1'}"
>
	<!-- One hidden heading per message, even within a sender group, so heading navigation
	     steps message by message. `select-none` keeps the name out of text copied across
	     messages. -->
	<svelte:element this={`h${authorHeadingLevel}`} class="sr-only select-none"
		>{$t(authorKey)}</svelte:element
	>
	{#if attachments.length > 0}
		<div class="max-w-17/20 md:max-w-3/4">
			<ChatAttachments {attachments} readonly={true} columns={2} {align} class="px-0" />
		</div>
	{/if}
	<Message class="flex w-full flex-col gap-2 {align === 'right' ? 'items-end' : 'items-start'}">
		{#if usesFilledBubble}
			<MessageBubble {align} variant="filled" hasTopAttachment={attachments.length > 0}>
				{message.displayText}
			</MessageBubble>
		{:else if isLimitNotice}
			{@render notice(LockIcon, $t('chat.notices.limit_reached'))}
		{:else if isGenerationFailedNotice}
			<ReplyActions notice={failedNotice} {onRetry} />
		{:else}
			<!-- AI messages: ghost/prose style with interleaved reasoning/tools/text -->
			{#if blocks.length > 0 || !isStopped}
				<MessageBubble {align} variant="ghost">
					{#each blocks as block (block.key)}
						{#if block.kind === 'trace'}
							<Trace.Root class="not-prose mb-4 text-sm">
								{#each block.items as item (item.key)}
									{#if item.kind === 'reasoning'}
										<ChatReasoning
											open={ctx.isReasoningOpen(`${message.id}:${item.key}`)}
											onOpenChange={(open) =>
												handleReasoningOpenChange(`${message.id}:${item.key}`, open)}
											isStreaming={item.isStreaming}
											hasContent={item.hasContent}
											content={item.text}
										/>
									{:else}
										<ChatTool toolPart={item.toolPart} phase={item.phase} />
									{/if}
								{/each}
							</Trace.Root>
						{:else}
							<Response
								content={block.text}
								animation={streamingTextAnimation(block.isStreaming)}
							/>
						{/if}
					{/each}
					{#if isHandoffMessage && showEmailPrompt && onSubmitEmail}
						<InlineEmailPrompt {currentEmail} {isEmailPending} {defaultEmail} {onSubmitEmail} />
					{/if}
				</MessageBubble>
			{/if}
			{#if isStopped && !hasText}
				<ReplyActions notice={stoppedNotice} {onRetry} />
			{:else if replyActions && !isRunning}
				<ReplyActions
					copyText={message.displayText.trim()}
					{onRetry}
					revealOnHover={!isLastMessage}
				/>
			{/if}
		{/if}
	</Message>
	{#if messageFooter}
		{@render messageFooter(message)}
	{/if}
</div>
