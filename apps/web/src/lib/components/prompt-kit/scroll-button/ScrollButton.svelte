<script lang="ts" module>
	import { cn } from '@repo/ui/src/utils.ts';
	import { type ButtonSize, type ButtonVariant } from '@repo/ui/src/components/ui/button/index.ts';

	export type ScrollButtonProps = {
		class?: string;
		variant?: ButtonVariant;
		// Kept for compatibility. ScrollButton's 40px circle is fixed and this prop does
		// not change it; it only ever shifted the padding of this icon-only button.
		size?: ButtonSize;
		ref?: HTMLElement | null;
		isAtBottom?: boolean;
		onScrollToBottom?: () => void;
		onclick?: (event: MouseEvent) => void;
	};
</script>

<script lang="ts">
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { getTranslate } from '@tolgee/svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import { chatContainerContext } from '../chat-container/chat-container-context.svelte.ts';
	import { browser } from '$app/env';

	const { t } = getTranslate();

	let {
		class: className,
		variant = 'outline',
		size: _size,
		ref = $bindable(null),
		isAtBottom,
		onScrollToBottom,
		onclick
	}: ScrollButtonProps = $props();

	// Lazy context retrieval to avoid SSR issues
	const scrollContext = browser ? chatContainerContext.getOr(null) : null;

	const resolvedIsAtBottom = $derived(isAtBottom ?? scrollContext?.isAtBottom ?? true);

	const handleClick = (event: MouseEvent) => {
		if (onScrollToBottom) {
			onScrollToBottom();
		} else {
			scrollContext?.scrollToBottom();
		}
		onclick?.(event);
	};
</script>

<Button
	bind:ref
	{variant}
	size="icon-lg"
	shape="pill"
	aria-label={$t('aria.scroll_to_bottom')}
	inert={resolvedIsAtBottom}
	class={cn(
		'transition-all duration-150 ease-out active:not-aria-[haspopup]:translate-y-0',
		className,
		// Merged after the caller class so no caller can make the hidden button hittable.
		!resolvedIsAtBottom
			? 'pointer-events-auto translate-y-0 scale-100 opacity-100'
			: 'pointer-events-none translate-y-4 scale-95 opacity-0'
	)}
	onclick={handleClick}
>
	<ChevronDown class="h-5 w-5" />
</Button>
