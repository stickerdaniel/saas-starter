import type { ConvexClient } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';
import { ConvexError } from 'convex/values';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type * as Exit from 'effect/Exit';
import { SvelteSet } from 'svelte/reactivity';
import { version } from '$app/env';
import { api } from '@repo/backend/convex/_generated/api.js';
import type { SupportErrorCode } from '@repo/backend/confect/support/errors.ts';
import type { Attachment } from '#lib/chat/index.js';
import {
	ChatConversation,
	type AwaitedTurn,
	type ChatSessionPort,
	type StreamCachePort
} from '#lib/chat/core/chat-session-port.svelte.ts';
import { ChatCommandError } from '#lib/chat/core/chat-command-error.js';
import { getChatSessionEpoch, isChatSessionCurrent } from '#lib/chat/core/chat-persisted-state.ts';
import { KeyedAcquisition } from '#lib/chat/core/keyed-acquisition.js';
import { SendOwnership, type SendClaim } from '#lib/chat/core/send-ownership.js';
import { observeClientEffect } from '#lib/effect/client-runtime.js';
import { StreamCacheManager } from '#lib/chat/core/stream-cache.js';
import { createOptimisticUpdate, type ListMessagesArgs } from '#lib/chat/core/optimistic.js';
import {
	CHAT_PAGE_SIZE,
	type MessagesQueryResponse
} from '@repo/backend/shared/chat/core/types.ts';
import { isSupportAiEnabled } from '@repo/product-config/src/config/support.ts';
import { normalizeSupportPageRoute } from '@repo/backend/shared/shared/support-page-route.ts';
import type { SupportNavigationState } from './support-navigation-state.svelte.ts';

// Support's send returns no prompt order, and the handoff acknowledgement and
// team replies are saved at the thread's latest order rather than the
// prompt's, so the wait settles on any assistant response after the prompt.
const UNORDERED_TURN: AwaitedTurn = { kind: 'unordered' };

export type SupportAssignedAdmin = { name?: string; image: string | null };

/** Thread metadata from a validated `getThread` read. */
export type SupportThreadMetadata = Pick<
	FunctionReturnType<typeof api.support.threads.getThread>,
	'isHandedOff' | 'assignedAdmin' | 'notificationEmail'
>;

export type SupportOperationIdentity = {
	threadId: string | null;
	generation: number;
	operationRevision: number;
};

type Empty = Record<never, never>;

type SupportSendResult = { threadId: string; threadCreated: boolean };

type WarmThread = FunctionReturnType<typeof api.support.threads.getOrCreateWarmThread>;

type ThreadReplacement = { readonly gone: string; readonly thread: Promise<WarmThread> };

type AcquisitionWait = Data.TaggedEnum<{
	None: Empty;
	Waiting: { readonly claim: SendClaim };
}>;
const AcquisitionWait = Data.taggedEnum<AcquisitionWait>();

type SupportScope = {
	readonly epoch: number;
	readonly generation: number;
	readonly operation: number;
	readonly navigation: number;
};

const sameScope = (a: SupportScope, b: SupportScope): boolean =>
	a.epoch === b.epoch &&
	a.generation === b.generation &&
	a.operation === b.operation &&
	a.navigation === b.navigation;

const mutate = <A>(run: () => Promise<A>): Effect.Effect<A, unknown> =>
	Effect.tryPromise({ try: run, catch: (error) => error });

type OwnerWaiter = { resolve: () => void; reject: (error: unknown) => void };

const OWNER_TIMEOUT_MS = 15_000;

const afterOwner = <T>(wait: Promise<void> | null, run: () => Promise<T>): Promise<T> =>
	wait ? wait.then(run) : run();

const firstPageOf = (threadId: string) => ({
	threadId,
	paginationOpts: { numItems: CHAT_PAGE_SIZE, cursor: null },
	streamArgs: { kind: 'list' as const, startOrder: 0 }
});

const isRefusedWith = (error: unknown, ...codes: SupportErrorCode[]): boolean =>
	error instanceof ConvexError && codes.includes(error.data?.code);

const conversationChanged = () => Effect.fail(new Error('Support conversation changed'));

/**
 * Conversation/session owner for customer support.
 *
 * This is the only support collaborator that implements the shared chat port.
 * Navigation is an explicit dependency used only for current-session adoption
 * and URL notification; support-only commands depend on this class through
 * narrow command ports in their own modules.
 */
export class SupportConversation implements ChatSessionPort {
	userId = $state<string | null>(null);
	ownerResolved = $state(false);
	threadId = $state<string | null>(null);
	#conversation = $state.raw(new ChatConversation());
	threadAgentName = $state<string | undefined>(undefined);
	isHandedOff = $state(false);
	assignedAdmin = $state<SupportAssignedAdmin | undefined>(undefined);
	notificationEmail = $state<string | null>(null);
	isSending = $state(false);
	error = $state<string | null>(null);
	threadGeneration = $state(0);
	isNewConversation = $state(false);
	isAwaitingStream = $state(false);
	rateLimitedUntil = $state<number | null>(null);

	/**
	 * Cache entries are keyed by thread-local message order, so the cache holds
	 * one thread at a time. Access after an established thread changes drops the
	 * old entries; provisional null-to-thread adoption keeps the first stream's.
	 */
	readonly streamCache: StreamCachePort = {
		getCachedReasoning: (order) => this.currentStreamCache().getCachedReasoning(order),
		updateReasoningCache: (order, reasoning) =>
			this.currentStreamCache().updateReasoningCache(order, reasoning),
		clearReasoningCache: (order) => this.currentStreamCache().clearReasoningCache(order)
	};

	private readonly threadStreamCache = new StreamCacheManager();
	private streamCacheThreadId: string | null = null;
	private client: ConvexClient | null = null;
	private operationRevision = 0;
	readonly #ownership = new SendOwnership({
		generation: () => this.threadGeneration,
		operation: () => this.operationRevision
	});
	readonly #acquisition = new KeyedAcquisition<SupportScope, string>(sameScope);
	readonly #ownerWaiters: OwnerWaiter[] = [];
	#requestOwner: (() => Promise<string | null>) | null = null;
	#onThreadReplaced: ((gone: string, threadId: string) => void) | null = null;
	readonly #emptyThreads = new SvelteSet<string>();
	#watchedThread: string | null = null;
	#stopWatching: () => void = () => {};
	#replacement: ThreadReplacement | null = null;
	#wait: AcquisitionWait = AcquisitionWait.None();

	constructor(
		private readonly navigation: SupportNavigationState,
		private readonly isAiUsable: () => boolean = () => true
	) {}

	get awaitsAgentReply(): boolean {
		return !this.isHandedOff && isSupportAiEnabled() && this.isAiUsable();
	}

	get conversation(): ChatConversation {
		return this.#conversation;
	}

	get hasThread(): boolean {
		return this.threadId !== null;
	}

	get awaitedTurn(): AwaitedTurn | null {
		return this.isAwaitingStream ? UNORDERED_TURN : null;
	}

	get isAwaitingReply(): boolean {
		return this.awaitsAgentReply && (this.isSending || this.isAwaitingStream);
	}

	get currentAgentName(): string | undefined {
		return this.threadAgentName;
	}

	get isRateLimited(): boolean {
		return this.rateLimitedUntil !== null && Date.now() < this.rateLimitedUntil;
	}

	private currentStreamCache(): StreamCacheManager {
		if (this.threadId !== this.streamCacheThreadId) {
			if (this.streamCacheThreadId !== null) this.threadStreamCache.clear();
			this.streamCacheThreadId = this.threadId;
		}
		return this.threadStreamCache;
	}

	setRateLimited(retryAfterMs: number): void {
		this.rateLimitedUntil = Date.now() + retryAfterMs;
	}

	clearRateLimit(): void {
		this.rateLimitedUntil = null;
	}

	setClient(client: ConvexClient): void {
		this.client = client;
	}

	setUserId(userId: string | null): void {
		this.userId = userId;
		this.ownerResolved = true;
		if (!userId) return;
		const waiters = this.#ownerWaiters.splice(0);
		for (const waiter of waiters) waiter.resolve();
	}

	setOwnerRequest(request: () => Promise<string | null>): void {
		this.#requestOwner = request;
	}

	/** Hear that a thread is gone and which one takes its place, before a view shows it. */
	setOnThreadReplaced(callback: (gone: string, threadId: string) => void): void {
		this.#onThreadReplaced = callback;
	}

	whenOwned(): Promise<void> {
		return this.ownerWait() ?? Promise.resolve();
	}

	/** @param refusal asks again although the page still names an owner, and ends the wait if the cookie names the same one. */
	private ownerWait(refusal?: unknown): Promise<void> | null {
		const request = this.#requestOwner;
		const refused = this.userId;
		if ((refused && !refusal) || !request) return null;
		const owned = new Promise<void>((resolve, reject) => {
			this.#ownerWaiters.push({ resolve, reject });
		});
		const timeout = setTimeout(
			() => this.#rejectOwnerWaiters(new Error('Support owner not established')),
			OWNER_TIMEOUT_MS
		);
		request()
			.then((owner) => {
				if (owner && owner === refused) throw refusal;
			})
			.catch((error: unknown) => this.#rejectOwnerWaiters(error));
		return owned.finally(() => clearTimeout(timeout));
	}

	#rejectOwnerWaiters(error: unknown): void {
		for (const waiter of this.#ownerWaiters.splice(0)) waiter.reject(error);
	}

	setNotificationEmail(email: string | null): void {
		this.notificationEmail = email;
	}

	setNewConversation(isNewConversation: boolean): void {
		this.isNewConversation = isNewConversation;
	}

	setAwaitingStream(awaiting: boolean): void {
		this.isAwaitingStream = awaiting;
	}

	setSending(sending: boolean): void {
		this.isSending = sending;
	}

	setError(error: string | null): void {
		this.error = error;
	}

	clearError(): void {
		this.error = null;
	}

	setHandedOff(isHandedOff: boolean): void {
		this.isHandedOff = isHandedOff;
	}

	get currentOperationRevision(): number {
		return this.operationRevision;
	}

	isSendOperationCurrent(
		epoch: number,
		generation: number,
		operationRevision = this.operationRevision
	): boolean {
		return (
			isChatSessionCurrent(epoch) &&
			this.threadGeneration === generation &&
			this.operationRevision === operationRevision
		);
	}

	captureOperationIdentity(): SupportOperationIdentity {
		return {
			threadId: this.threadId,
			generation: this.threadGeneration,
			operationRevision: this.operationRevision
		};
	}

	isOperationIdentityCurrent(identity: SupportOperationIdentity): boolean {
		return (
			this.threadId === identity.threadId &&
			this.threadGeneration === identity.generation &&
			this.operationRevision === identity.operationRevision
		);
	}

	#scope(): SupportScope {
		return {
			epoch: getChatSessionEpoch(),
			generation: this.threadGeneration,
			operation: this.operationRevision,
			navigation: this.navigation.operationRevision
		};
	}

	#admits(scope: SupportScope): boolean {
		return sameScope(scope, this.#scope());
	}

	#endWait(claim: SendClaim): void {
		if (this.#wait._tag === 'Waiting' && this.#wait.claim === claim) {
			this.#wait = AcquisitionWait.None();
		}
	}

	/** Stop an older warm-thread request from belonging to the active session. */
	invalidateWarmThreadAcquisition(): void {
		this.navigation.invalidateOperation();
		if (this.#wait._tag === 'Waiting' && this.#ownership.isLatest(this.#wait.claim)) {
			this.isSending = false;
		}
		this.#acquisition.invalidate();
		this.#wait = AcquisitionWait.None();
	}

	/**
	 * Initialize or load an established thread.
	 * Cross-thread changes invalidate stale warm-thread work and clear the old
	 * send lock; re-entering the same thread preserves its active stream lock.
	 */
	setThread(
		threadId: string | null,
		agentName?: string,
		isHandedOff?: boolean,
		assignedAdmin?: SupportAssignedAdmin,
		notificationEmail?: string | null
	): void {
		if (threadId !== this.threadId) {
			const establishedThreadChanged = this.threadId !== null;
			this.invalidateWarmThreadAcquisition();
			this.#ownership.supersede();
			this.operationRevision++;
			if (establishedThreadChanged) this.threadGeneration++;
			this.isSending = false;
			this.isAwaitingStream = false;
			this.#conversation = new ChatConversation(threadId);
		}
		this.threadId = threadId;
		this.threadAgentName = agentName;
		this.isHandedOff = isHandedOff ?? false;
		this.assignedAdmin = assignedAdmin;
		this.notificationEmail = notificationEmail ?? null;
	}

	/**
	 * Adopt a URL-selected thread. A different thread takes the metadata of its
	 * validated read, or none without one; the thread already selected keeps the
	 * metadata and send lock it has loaded.
	 */
	selectThreadFromUrl(threadId: string, metadata?: SupportThreadMetadata): void {
		if (threadId !== this.threadId) {
			const establishedThreadChanged = this.threadId !== null;
			this.invalidateWarmThreadAcquisition();
			this.#ownership.supersede();
			this.operationRevision++;
			if (establishedThreadChanged) this.threadGeneration++;
			this.isSending = false;
			this.isAwaitingStream = false;
			this.threadAgentName = undefined;
			this.isHandedOff = metadata?.isHandedOff ?? false;
			this.assignedAdmin = metadata?.assignedAdmin;
			this.notificationEmail = metadata?.notificationEmail ?? null;
			this.#conversation = new ChatConversation(threadId);
		}
		this.threadId = threadId;
		this.isNewConversation = false;
	}

	/** Begin a distinct compose session even when the previous thread was null. */
	beginNewConversation(): void {
		this.invalidateWarmThreadAcquisition();
		this.#ownership.supersede();
		this.operationRevision++;
		this.isSending = false;
		this.isAwaitingStream = false;
		this.threadId = null;
		this.#conversation = new ChatConversation();
		this.threadAgentName = undefined;
		this.isHandedOff = false;
		this.assignedAdmin = undefined;
		this.notificationEmail = null;
		this.isNewConversation = true;
		this.threadGeneration++;
	}

	/** Open the unused thread of the current owner, or of the next one when the session is gone. */
	openWarmThread(client: ConvexClient): Promise<WarmThread> {
		const open = () =>
			client.mutation(api.support.threads.getOrCreateWarmThread, {
				pageUrl: typeof window !== 'undefined' ? window.location.href : undefined
			});
		return afterOwner(this.ownerWait(), open).catch((error: unknown) => {
			const owned = isRefusedWith(error, 'SUPPORT_AUTHENTICATION_REQUIRED')
				? this.ownerWait(error)
				: null;
			if (!owned) throw error;
			return owned.then(open);
		});
	}

	/** Record what the messages query answered. A lost owner makes the query fail, so its last answer stays. */
	noteMessages(threadId: string, { page }: Pick<MessagesQueryResponse, 'page'>): void {
		if (page.every(({ metadata }) => metadata?.optimistic)) this.#emptyThreads.add(threadId);
		else this.#emptyThreads.delete(threadId);
	}

	#watchUntilUsed(threadId: string): void {
		this.#stopWatching();
		if (this.#watchedThread) this.#emptyThreads.delete(this.#watchedThread);
		this.#watchedThread = threadId;
		const stop = this.client?.onUpdate(
			api.support.messages.listMessages,
			firstPageOf(threadId),
			(messages) => {
				this.noteMessages(threadId, messages);
				if (!this.#emptyThreads.has(threadId)) this.#stopWatching();
			},
			() => {}
		);
		this.#stopWatching = () => {
			stop?.();
			this.#stopWatching = () => {};
		};
	}

	/** Ends the subscription. A send still on its way keeps what the last answer said about its thread. */
	dispose(): void {
		this.client = null;
		this.#stopWatching();
	}

	/**
	 * Whether the server refused `threadId` for good and a new thread loses no
	 * conversation: the thread no longer exists, or this tab knows it as empty
	 * and its owner is no longer the one this browser has.
	 */
	#isGone(threadId: string, error: unknown): boolean {
		return (
			isRefusedWith(error, 'SUPPORT_THREAD_NOT_FOUND') ||
			(this.#emptyThreads.has(threadId) &&
				isRefusedWith(error, 'SUPPORT_AUTHENTICATION_REQUIRED', 'SUPPORT_THREAD_FORBIDDEN'))
		);
	}

	/** Every message refused by the same gone thread goes to the same new one. */
	#replacementFor(client: ConvexClient, gone: string): ThreadReplacement {
		if (this.#replacement?.gone !== gone) {
			this.#replacement = { gone, thread: this.openWarmThread(client) };
		}
		return this.#replacement;
	}

	#sendToReplacement(
		client: ConvexClient,
		epoch: number,
		conversation: ChatConversation,
		gone: string,
		refusal: unknown,
		dispatch: (threadId: string) => Effect.Effect<void, unknown>
	): Effect.Effect<SupportSendResult, unknown> {
		return Effect.gen({ self: this }, function* () {
			if (!isChatSessionCurrent(epoch)) return yield* Effect.fail(refusal);
			const replacement = this.#replacementFor(client, gone);
			return yield* Effect.gen({ self: this }, function* () {
				const thread = yield* mutate(() => replacement.thread);
				if (!isChatSessionCurrent(epoch)) return yield* Effect.fail(refusal);
				yield* dispatch(thread.threadId);
				if (isChatSessionCurrent(epoch)) this.#adoptReplacement(conversation, gone, thread);
				return { threadId: thread.threadId, threadCreated: true };
			}).pipe(
				Effect.tapError(() =>
					Effect.sync(() => {
						if (this.#replacement === replacement) this.#replacement = null;
					})
				)
			);
		});
	}

	/** Move the conversation once its new thread holds the message, so a refused text returns to the view it left. */
	#adoptReplacement(conversation: ChatConversation, gone: string, thread: WarmThread): void {
		if (conversation.threadId !== gone) return;
		conversation.replace(thread.threadId);
		this.#onThreadReplaced?.(gone, thread.threadId);
		if (this.#conversation !== conversation) return;
		this.threadId = thread.threadId;
		this.threadAgentName = undefined;
		this.isHandedOff = false;
		this.assignedAdmin = undefined;
		this.notificationEmail = thread.notificationEmail ?? null;
		if (this.navigation.currentView !== 'overview') {
			this.navigation.emitThreadChange(thread.threadId);
		}
	}

	/**
	 * Return the active thread or acquire one with a single in-flight mutation.
	 * A completion is adopted only by the session/view that requested it.
	 */
	async ensureThread(client: ConvexClient): Promise<string> {
		if (this.threadId) return this.threadId;

		const scope = this.#scope();
		const conversation = this.#conversation;
		return this.#acquisition.acquire(scope, () =>
			this.openWarmThread(client).then((result) => {
				if (!this.#admits(scope)) return result.threadId;
				this.#watchUntilUsed(result.threadId);
				if (conversation.threadId === null) conversation.assign(result.threadId);
				if (!this.threadId) {
					this.threadId = result.threadId;
					this.notificationEmail = result.notificationEmail ?? null;
					this.navigation.emitThreadChange(result.threadId);
				}
				return result.threadId;
			})
		);
	}

	ensureConfiguredThread(): Promise<string> | null {
		return this.client ? this.ensureThread(this.client) : null;
	}

	sendMessage(
		client: ConvexClient,
		prompt: string,
		options?: {
			fileIds?: string[];
			attachments?: Attachment[];
			threadId?: string;
		}
	): Promise<SupportSendResult> {
		return new Promise((resolve, reject) => {
			const trimmedPrompt = prompt.trim();
			if (!trimmedPrompt) throw new ChatCommandError('empty_input');
			if (this.isAwaitingReply) {
				throw new ChatCommandError('send_in_progress');
			}

			const scope = this.#scope();
			const conversation = this.#conversation;
			const claim = this.#ownership.claim();
			this.#wait = AcquisitionWait.None();
			this.setSending(true);

			let threadCreated = false;

			const program = Effect.gen({ self: this }, function* () {
				let threadId = options?.threadId ?? this.threadId;
				if (!threadId) this.#wait = AcquisitionWait.Waiting({ claim });
				const joined = threadId ? undefined : this.#acquisition.current(scope);
				if (joined) {
					threadId = yield* mutate(() => joined).pipe(
						Effect.catchCause((cause) =>
							this.#admits(scope) ? Effect.succeed(null) : Effect.failCause(cause)
						)
					);
					if (!this.#admits(scope)) return yield* conversationChanged();
				}

				if (!threadId) {
					threadId = yield* mutate(() => this.ensureThread(client));
					threadCreated = true;
				}
				if (!this.#admits(scope)) return yield* conversationChanged();

				if (!this.threadId) {
					if (conversation.threadId === null) conversation.assign(threadId);
					this.threadId = threadId;
					this.navigation.showChat();
				}

				if (!this.#admits(scope)) return yield* conversationChanged();
				this.#endWait(claim);
				const dispatch = (sentThreadId: string) => {
					const queryArgs: ListMessagesArgs = firstPageOf(sentThreadId);
					return mutate(() =>
						client.mutation(
							api.support.messages.sendMessage,
							{
								threadId: sentThreadId,
								prompt: trimmedPrompt,
								fileIds: options?.fileIds?.length ? options.fileIds : undefined,
								// Read per message because the thread keeps only the route
								// captured before its first message.
								pageUrl: normalizeSupportPageRoute(
									typeof window !== 'undefined' ? window.location.pathname : undefined
								),
								// The bundle this tab runs, which a stale tab keeps after a deploy.
								appVersion: version
							},
							{
								optimisticUpdate: createOptimisticUpdate(
									api.support.messages.listMessages,
									queryArgs,
									'user',
									trimmedPrompt,
									{
										attachments: options?.attachments?.length ? options.attachments : undefined
									}
								)
							}
						)
					).pipe(Effect.asVoid);
				};
				const sentThreadId = threadId;
				return yield* dispatch(sentThreadId).pipe(
					Effect.as({ threadId: sentThreadId, threadCreated }),
					Effect.catch((refusal) =>
						this.#isGone(sentThreadId, refusal)
							? this.#sendToReplacement(
									client,
									scope.epoch,
									conversation,
									sentThreadId,
									refusal,
									dispatch
								)
							: Effect.fail(refusal)
					)
				);
			});

			const settle = (exit: Exit.Exit<SupportSendResult, unknown>) => {
				try {
					resolve(
						this.#ownership.settle(claim, exit, {
							success: () => {
								if (this.awaitsAgentReply) this.isAwaitingStream = true;
							},
							failure: () => {
								console.error('[SupportConversation.sendMessage] Failed');
								this.setError('send_failed');
							},
							release: () => this.#endWait(claim),
							settle: () => this.setSending(false)
						})
					);
				} catch (error) {
					reject(error);
				}
			};
			observeClientEffect(program, settle);
		});
	}

	forgetChatSession(): void {
		this.#ownership.supersede();
		this.operationRevision++;
		this.#replacement = null;
		this.#acquisition.invalidate();
		this.#wait = AcquisitionWait.None();
		this.isSending = false;
		this.isAwaitingStream = false;
		this.error = null;
		this.rateLimitedUntil = null;
	}

	reset(): void {
		this.invalidateWarmThreadAcquisition();
		this.#ownership.supersede();
		this.operationRevision++;
		this.userId = null;
		this.ownerResolved = false;
		this.threadId = null;
		this.#conversation = new ChatConversation();
		this.threadAgentName = undefined;
		this.isHandedOff = false;
		this.assignedAdmin = undefined;
		this.notificationEmail = null;
		this.isSending = false;
		this.error = null;
		this.isNewConversation = false;
	}
}
