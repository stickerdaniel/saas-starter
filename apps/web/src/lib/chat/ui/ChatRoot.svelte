<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { untrack, type Snippet } from 'svelte';
	import type { ChatSessionPort } from '../core/chat-session-port.svelte.ts';
	import {
		appendDeltaPage,
		deltaCursors,
		noStreamDeltas,
		scopeStreamDeltas
	} from '../core/delta-stream-cursors.js';
	import {
		CHAT_PAGE_SIZE,
		type ChatMessagesQuery,
		type DisplayMessage
	} from '@repo/backend/shared/chat/core/types.ts';
	import { setChatUIContext, type ChatUIContext } from './chat-context.svelte.ts';
	import {
		buildDisplayMessages,
		dedupeChatDisplayMessages,
		decodeStreamingUIMessages,
		getActiveStreamIds,
		getListStreamMessages,
		getNormalizedMessages,
		getStreamDeltas,
		hasAwaitedResponseStarted,
		selectThreadStreamingUIMessages,
		type MessagesQueryResponse,
		type ThreadStreamingUIMessages
	} from './streaming-display.js';
	import { syncReasoningAccordionState } from './reasoning-accordion-sync.js';

	let {
		threadId,
		api,
		externalCore,
		externalUIContext,
		listMessagesArgs,
		pageSize = CHAT_PAGE_SIZE,
		perspective = 'customer',
		onLoadError,
		children
	}: {
		/** Thread ID (required for loading messages) */
		threadId: string | null;
		/** Read-only message subscriptions; the sending surface owns its command API. */
		api: {
			listMessages: ChatMessagesQuery;
		};
		/** Chat session state owned by the embedding surface. */
		externalCore: ChatSessionPort;
		/** UI context owned and disposed by the embedding surface. */
		externalUIContext: ChatUIContext;
		/** Additional args for the listMessages query */
		listMessagesArgs?: Record<string, unknown>;
		/** Number of messages per page */
		pageSize?: number;
		/** Who writes here; a 'staff' reply shows once the thread it answers has loaded */
		perspective?: 'customer' | 'staff';
		/** Hears every refusal of the messages of `threadId`. */
		onLoadError?: (error: Error, threadId: string) => void;
		/** Child components */
		children: Snippet;
	} = $props();

	// Core ownership is fixed for the component lifetime; swapping requires remount.
	// svelte-ignore state_referenced_locally
	const core: ChatSessionPort = externalCore;

	// svelte-ignore state_referenced_locally
	const uiContext = externalUIContext;
	setChatUIContext(uiContext);

	// Before the composer renders the conversation the session moved to.
	$effect.pre(() => {
		void core.conversation;
		void core.threadId;
		uiContext.activate();
	});

	// Query messages with streamArgs for streaming support
	// API reference is stable for component lifetime; threadId is reactive in the closure.
	// svelte-ignore state_referenced_locally
	const messagesQuery = useQuery(api.listMessages, () =>
		threadId
			? {
					threadId: threadId,
					...listMessagesArgs,
					paginationOpts: { numItems: pageSize, cursor: null },
					streamArgs: { kind: 'list' as const, startOrder: 0 }
				}
			: 'skip'
	);

	$effect(() => {
		const { error } = messagesQuery;
		if (error && threadId) onLoadError?.(error, threadId);
	});

	// Extract active stream IDs for delta query
	const activeStreamIds = $derived.by(() => {
		return getActiveStreamIds(
			getListStreamMessages(messagesQuery.data as MessagesQueryResponse | undefined)
		);
	});

	// Deltas received so far. The scoped view drops other threads and ended
	// streams as soon as the thread or stream list changes, even when no page
	// arrives because the deltas query is skipped.
	// svelte-ignore state_referenced_locally
	let receivedDeltas = $state.raw(noStreamDeltas(threadId));
	const currentDeltas = $derived(scopeStreamDeltas(receivedDeltas, threadId, activeStreamIds));

	// Commit the scoped view so dropped deltas are released and a thread that
	// comes back starts from cursor 0. Scoping is idempotent, so this settles
	// after one write.
	$effect(() => {
		if (currentDeltas !== untrack(() => receivedDeltas)) receivedDeltas = currentDeltas;
	});

	// Second query: text deltas for active streams. The component returns at
	// most 100 deltas per stream from a cursor, so each received page moves the
	// cursors forward and resubscribes for the rest.
	// svelte-ignore state_referenced_locally
	const deltasQuery = useQuery(api.listMessages, () =>
		threadId && activeStreamIds.length > 0
			? {
					threadId: threadId,
					...listMessagesArgs,
					paginationOpts: { numItems: 0, cursor: null },
					streamArgs: {
						kind: 'deltas' as const,
						cursors: deltaCursors(activeStreamIds, currentDeltas)
					}
				}
			: 'skip'
	);

	// convex-svelte reads the local result for the current args, so a page
	// always answers the current cursors; it is undefined between subscriptions.
	$effect(() => {
		const data = deltasQuery.data as MessagesQueryResponse | undefined;
		if (!data) return;
		const next = untrack(() =>
			appendDeltaPage(currentDeltas, activeStreamIds, getStreamDeltas(data))
		);
		if (next !== untrack(() => receivedDeltas)) receivedDeltas = next;
	});

	// Get messages from query - optimistic updates are handled by Convex's store.setQuery
	// When a mutation calls createOptimisticUpdate(), the query cache is updated immediately
	// and automatically reverts if the mutation fails. Convex has nothing to update while the
	// thread or its first page is missing, so the composer's own sends stand in until then.
	const allMessages = $derived.by(() => {
		const data = messagesQuery.data as MessagesQueryResponse | undefined;
		if (data) return getNormalizedMessages(data);
		return perspective === 'customer' ? uiContext.sendingMessages : [];
	});

	const streamMessages = $derived.by(() => {
		return getListStreamMessages(messagesQuery.data as MessagesQueryResponse | undefined);
	});

	const allDeltas = $derived([...currentDeltas.streams.values()].flat());

	let decodedStreamingUIMessages: ThreadStreamingUIMessages | null = $state(null);
	const streamingUIMessages = $derived(
		selectThreadStreamingUIMessages(decodedStreamingUIMessages, threadId)
	);

	$effect(() => {
		const currentThreadId = threadId;
		const currentStreamMessages = streamMessages;
		const currentDeltas = allDeltas;
		let cancelled = false;

		if (!currentThreadId || currentStreamMessages.length === 0) {
			decodedStreamingUIMessages = null;
			return;
		}

		void (async () => {
			try {
				const decodedMessages = await decodeStreamingUIMessages(
					currentThreadId,
					currentStreamMessages,
					currentDeltas
				);
				if (cancelled) return;
				decodedStreamingUIMessages = { threadId: currentThreadId, messages: decodedMessages };
			} catch {
				if (cancelled) return;
				decodedStreamingUIMessages = null;
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	const renderDisplayMessages = $derived.by((): DisplayMessage[] =>
		dedupeChatDisplayMessages(
			buildDisplayMessages({
				allMessages,
				streamingUIMessages,
				streamCache: core.streamCache
			})
		)
	);

	// Update UI context with display messages
	$effect(() => {
		// Defensive UI guard: query/stream reconciliation should not duplicate IDs, but collapse any
		// transient duplicates here so keyed message rendering cannot crash.
		uiContext.setDisplayMessages(renderDisplayMessages);
	});

	// Track when messages query has resolved (prevents suggestion chip flash)
	const messagesReady = $derived(messagesQuery.data !== undefined);
	$effect(() => {
		uiContext.setMessagesReady(messagesReady);
	});

	// Clear awaiting state once the awaited turn's response becomes visible. The
	// usual reply starts a stream, while terminal system notices arrive without one.
	$effect(() => {
		const turn = core.awaitedTurn;
		if (turn === null) return;
		if (hasAwaitedResponseStarted(renderDisplayMessages, turn)) {
			core.setAwaitingStream(false);
		}
	});

	// Auto-manage reasoning accordion state for interleaved reasoning/tool/text parts.
	// Only the last overall part can be considered the active streaming reasoning part.
	$effect(() => {
		syncReasoningAccordionState(renderDisplayMessages, uiContext);
	});
</script>

{@render children()}
