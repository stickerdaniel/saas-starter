import { createContext } from 'svelte';
import { getChatSessionEpoch } from '#lib/chat/core/chat-persisted-state.ts';
import { ChatComposer } from '#lib/chat/ui/chat-composer.svelte.ts';
import {
	SupportConversation,
	type SupportAssignedAdmin,
	type SupportThreadMetadata
} from './support-conversation.svelte.ts';
import { SupportHandoffCommands } from './support-handoff-commands.svelte.ts';
import { SupportNavigationState } from './support-navigation-state.svelte.ts';
import { SupportNotificationCommands } from './support-notification-commands.svelte.ts';

/**
 * Customer-support composition root.
 *
 * Components reach focused state and commands through the owned collaborators.
 * This root retains only feature actions that intentionally coordinate more
 * than one collaborator.
 */
export class SupportContext {
	readonly navigation: SupportNavigationState;
	readonly conversation: SupportConversation;
	readonly handoff: SupportHandoffCommands;
	readonly notifications: SupportNotificationCommands;
	/** Holds the widget's text and files and settles its sends, while its view comes and goes with the panel. */
	readonly composer: ChatComposer;

	/** @param composer the surface's composer when it outlives this root; one is made otherwise. */
	constructor(isAiUsable: () => boolean = () => true, composer?: ChatComposer) {
		this.navigation = new SupportNavigationState();
		this.conversation = new SupportConversation(this.navigation, isAiUsable);
		this.handoff = new SupportHandoffCommands(this.conversation);
		this.notifications = new SupportNotificationCommands(this.conversation);
		this.composer =
			composer ??
			new ChatComposer({ surface: 'support', saveDrafts: 'on-switch', storeFiles: true });
		this.conversation.setOnThreadReplaced((gone, threadId) =>
			this.composer.replaceThread(gone, threadId)
		);
	}

	requestWidgetOpen(): void {
		this.navigation.requestWidgetOpen(this.conversation.hasThread);
	}

	selectThread(
		threadId: string,
		agentName?: string,
		isHandedOff?: boolean,
		assignedAdmin?: SupportAssignedAdmin,
		notificationEmail?: string | null
	): void {
		this.conversation.setThread(threadId, agentName, isHandedOff, assignedAdmin, notificationEmail);
		this.conversation.setNewConversation(false);
		this.navigation.selectThread(threadId);
	}

	selectThreadFromUrl(threadId: string, metadata?: SupportThreadMetadata): void {
		this.conversation.selectThreadFromUrl(threadId, metadata);
		this.navigation.selectThreadFromUrl();
	}

	startNewThread(): void {
		this.conversation.beginNewConversation();
		this.navigation.startNewThread();
		const epoch = getChatSessionEpoch();
		const generation = this.conversation.threadGeneration;
		const navigationRevision = this.navigation.operationRevision;

		void this.conversation.ensureConfiguredThread()?.catch(() => {
			if (
				!this.conversation.isSendOperationCurrent(epoch, generation) ||
				this.navigation.operationRevision !== navigationRevision
			) {
				return;
			}
			console.error('[SupportContext.startNewThread] Failed');
			this.conversation.setError('thread_start_failed');
		});
	}

	goBack(): void {
		if (!this.conversation.hasThread) {
			this.conversation.invalidateWarmThreadAcquisition();
		}
		this.navigation.goBack();
	}
}

/** One feature-level provider; collaborators are reached through this root. */
const [get, set] = createContext<SupportContext>();
export const supportContext = { get, set };
