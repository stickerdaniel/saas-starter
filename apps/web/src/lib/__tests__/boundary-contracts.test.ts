import type { ComponentProps } from 'svelte';
import type ChatInput from '#lib/chat/ui/ChatInput.svelte';
import type ChatRoot from '#lib/chat/ui/ChatRoot.svelte';
import { describe, expectTypeOf, it } from 'vitest';
import type { ChatCore } from '#lib/chat/core/chat-core.svelte.ts';
import type { ChatCoreErrorCode } from '#lib/chat/index.js';
import type {
	ChatConversation,
	ChatSessionPort,
	StreamCachePort
} from '#lib/chat/core/chat-session-port.svelte.ts';
import type { ChatUIContext } from '#lib/chat/ui/chat-context.svelte.ts';
import type { SupportConversation } from '#lib/components/customer-support/support-conversation.svelte.ts';
import type SidebarProvider from '@repo/ui/testing/src/components/ui/sidebar/sidebar-provider.svelte';

describe('first-party boundary compile-time contracts', () => {
	it('shares a structural chat session, never a concrete manager', () => {
		expectTypeOf<ChatCore>().toExtend<ChatSessionPort>();
		expectTypeOf<SupportConversation>().toExtend<ChatSessionPort>();
		expectTypeOf<ConstructorParameters<typeof ChatUIContext>[0]>().toEqualTypeOf<ChatSessionPort>();
		expectTypeOf<
			ComponentProps<typeof ChatRoot>['externalCore']
		>().toEqualTypeOf<ChatSessionPort>();
		expectTypeOf<{ api: never }>().not.toExtend<
			Pick<ComponentProps<typeof ChatRoot>, 'externalCore'>
		>();
		expectTypeOf<ChatSessionPort['conversation']>().toEqualTypeOf<ChatConversation>();
		expectTypeOf<Pick<ChatConversation, 'threadId'>>().toEqualTypeOf<{
			readonly threadId: string | null;
		}>();
		expectTypeOf<ChatSessionPort['streamCache']>().toEqualTypeOf<StreamCachePort>();
		expectTypeOf<ChatSessionPort['setAwaitingStream']>().toEqualTypeOf<
			(awaiting: boolean) => void
		>();
		expectTypeOf<ChatCore['error']>().toEqualTypeOf<ChatCoreErrorCode | null>();
		expectTypeOf<Parameters<ChatCore['setError']>[0]>().toEqualTypeOf<ChatCoreErrorCode | null>();
		expectTypeOf<{ threadId: number }>().not.toExtend<ChatSessionPort>();
	});

	it('refuses a composer without a dispatch', () => {
		// Submitting empties the composer and settles the send as accepted, so a
		// missing dispatch would drop the message.
		expectTypeOf<Omit<ComponentProps<typeof ChatInput>, 'onSend'>>().not.toExtend<
			ComponentProps<typeof ChatInput>
		>();
	});

	it('refuses a sidebar provider without a navigation registration', () => {
		expectTypeOf<Omit<ComponentProps<typeof SidebarProvider>, 'afterNavigate'>>().not.toExtend<
			ComponentProps<typeof SidebarProvider>
		>();
	});
});
