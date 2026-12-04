<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import { useMutationObserver } from 'runed';
	import * as Command from '@repo/ui/src/components/ui/command/index.ts';
	import { cn } from '@repo/ui/src/utils.ts';

	let {
		children,
		ref = $bindable(null),
		class: className,
		onHighlight,
		...restProps
	}: ComponentProps<typeof Command.Item> & {
		onHighlight?: () => void;
		'data-selected'?: string;
		'aria-selected'?: boolean;
	} = $props();

	useMutationObserver(
		() => ref,
		(mutations) => {
			for (const mutation of mutations) {
				if (
					mutation.type === 'attributes' &&
					mutation.attributeName === 'aria-selected' &&
					ref?.getAttribute('aria-selected') === 'true'
				) {
					onHighlight?.();
				}
			}
		},
		{
			attributes: true
		}
	);
</script>

<Command.Item
	bind:ref
	class={cn(
		'h-9 rounded-md border border-transparent !px-3 font-medium data-[selected=true]:border-input data-[selected=true]:bg-input/50',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</Command.Item>
