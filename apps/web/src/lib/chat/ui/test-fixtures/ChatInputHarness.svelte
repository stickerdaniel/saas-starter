<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import ChatRoot from '../ChatRoot.svelte';
	import ChatInput from '../ChatInput.svelte';
	import type { ChatUIContext } from '../chat-context.svelte.ts';

	type InputProps = ComponentProps<typeof ChatInput>;

	// Tests that never submit leave the dispatch out; the composer itself requires one.
	let {
		context,
		onSend = () => {},
		onStop,
		showFileButton = false,
		compact = false
	}: { context: ChatUIContext } & Partial<
		Pick<InputProps, 'onSend' | 'onStop' | 'showFileButton' | 'compact'>
	> = $props();
</script>

<ChatRoot
	threadId={context.core.threadId}
	externalCore={context.core}
	externalUIContext={context}
	api={{ listMessages: api.aiChat.messages.listMessages }}
>
	<ChatInput {onSend} {onStop} {showFileButton} {compact} />
</ChatRoot>
