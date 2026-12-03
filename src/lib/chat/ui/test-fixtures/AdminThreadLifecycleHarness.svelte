<script module lang="ts">
	export const adminThreadLifecycle: {
		setThreadId?: (threadId: string) => void;
	} = {};
</script>

<script lang="ts">
	import { ChatComposer } from '../chat-composer.svelte.ts';
	import AdminThreadChat from '../../../../routes/[[lang]]/admin/support/thread-chat.svelte';

	let { initialThreadId }: { initialThreadId: string } = $props();
	// Initial seed for the fixture's own thread state.
	// svelte-ignore state_referenced_locally
	let threadId = $state(initialThreadId);
	const composer = new ChatComposer({ surface: 'admin-support', storeFiles: true });
	adminThreadLifecycle.setThreadId = (next) => (threadId = next);
</script>

<AdminThreadChat {threadId} {composer} />
