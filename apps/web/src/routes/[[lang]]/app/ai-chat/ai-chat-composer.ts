import { chatComposerFor } from '#lib/chat/ui/chat-composer.svelte.ts';

/** The one composer of the AI chat, for its page and for the sidebar that deletes its threads. */
export const aiChatComposer = () => chatComposerFor('ai-chat', { storeFiles: true });
