<script lang="ts">
	import MessageSquareIcon from '@lucide/svelte/icons/message-square';
	import { cn } from '@repo/ui/src/utils.ts';

	let { class: className }: { class?: string } = $props();
</script>

<!-- Single source of truth for the support launcher glyph (mirrored). -->
<div class="-scale-x-100">
	<MessageSquareIcon class={cn('size-6 fill-current', className)} />
</div>
