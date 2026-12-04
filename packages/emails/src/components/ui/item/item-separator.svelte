<script lang="ts">
	import { Separator } from '../separator/index.js';
	import { cn } from '@repo/ui/src/utils.ts';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: ComponentProps<typeof Separator> = $props();
</script>

<Separator
	bind:ref
	data-slot="item-separator"
	orientation="horizontal"
	class={cn('my-0', className)}
	{...restProps}
/>
