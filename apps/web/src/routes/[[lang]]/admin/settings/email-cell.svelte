<script lang="ts">
	import { TruncatedText } from '@repo/ui/src/components/ui/truncated-text/index.ts';

	let { email }: { email: string } = $props();
</script>

<div class="font-medium">
	<TruncatedText text={email} />
</div>
