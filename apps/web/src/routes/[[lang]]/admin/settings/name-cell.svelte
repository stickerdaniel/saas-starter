<script lang="ts">
	import { TruncatedText } from '@repo/ui/src/components/ui/truncated-text/index.ts';

	let { name }: { name?: string } = $props();
</script>

<div class={name ? 'text-muted-foreground' : 'text-muted-foreground/50'}>
	<TruncatedText text={name || '-'} />
</div>
