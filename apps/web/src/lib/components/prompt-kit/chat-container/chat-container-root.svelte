<script lang="ts">
	import {
		ChatContainerContext,
		chatContainerContext,
		type ResizeMode,
		type InitialMode
	} from './chat-container-context.svelte.ts';
	import type { Snippet } from 'svelte';
	import { cn } from '@repo/ui/src/utils.ts';
	import { watch } from 'runed';
	import { untrack } from 'svelte';

	let {
		children,
		class: className,
		resize = 'smooth',
		initial = 'instant',
		ref = $bindable(null),
		ctx,
		...restProps
	}: {
		children?: Snippet;
		class?: string;
		resize?: ResizeMode;
		initial?: InitialMode;
		ref?: HTMLElement | null;
		/** Optional externally-created context instance. If omitted, one is created internally. */
		ctx?: ChatContainerContext;
		[key: string]: any;
	} = $props();

	const context = chatContainerContext.set(untrack(() => ctx) ?? new ChatContainerContext());
	$effect(() => {
		context.setModes(resize, initial);
	});

	watch(
		() => ref,
		() => {
			context.setElement(ref);
			return () => context.setElement(null);
		}
	);
</script>

<div
	bind:this={ref}
	class={cn('flex scrollbar-stable flex-col overflow-y-scroll', className)}
	role="log"
	{...restProps}
>
	{@render children?.()}
</div>
