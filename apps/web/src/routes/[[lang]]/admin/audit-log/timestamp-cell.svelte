<script lang="ts">
	import { TruncatedText } from '@repo/ui/src/components/ui/truncated-text/index.ts';

	let { text }: { text: string } = $props();
</script>

<div class="text-sm">
	<TruncatedText {text} />
</div>
