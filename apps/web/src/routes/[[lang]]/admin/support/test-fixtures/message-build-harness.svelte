<script lang="ts">
	import * as Tooltip from '@repo/ui/src/components/ui/tooltip/index.ts';
	import MessageBuild from '../message-build.svelte';

	let { build }: { build: string } = $props();
</script>

<!-- The app root provides the tooltip context the footer uses. -->
<Tooltip.Provider>
	<MessageBuild {build} />
</Tooltip.Provider>
