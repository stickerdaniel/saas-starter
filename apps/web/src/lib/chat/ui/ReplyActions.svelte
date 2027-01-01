<script lang="ts">
	import type { Snippet } from 'svelte';
	import { getTranslate } from '@tolgee/svelte';
	import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { CopyButton } from '@repo/ui/src/components/ui/copy-button/index.ts';
	import * as Tooltip from '@repo/ui/src/components/ui/tooltip/index.ts';
	import { cn } from '@repo/ui/src/utils.ts';
	import { getChatUIContext } from './chat-context.svelte.ts';

	let {
		notice,
		copyText = '',
		onRetry,
		revealOnHover = false
	}: {
		/** A line about the reply that the controls follow */
		notice?: Snippet;
		/** What Copy copies; empty hides it */
		copyText?: string;
		/** Generates the reply again; left out hides Try again */
		onRetry?: () => void;
		/** Shows the controls only for a pointer over the message or focus in it; always on touch */
		revealOnHover?: boolean;
	} = $props();

	const { t } = getTranslate();
	const ctx = getChatUIContext();

	function handleRetry() {
		ctx.returnFocusToComposer();
		onRetry?.();
	}
</script>

{#if notice || copyText || onRetry}
	<div
		class={cn(
			'flex items-center gap-1 pointer-coarse:gap-3',
			notice && 'max-sm:flex-col max-sm:items-start max-sm:gap-1',
			revealOnHover &&
				'opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 pointer-coarse:opacity-100'
		)}
	>
		{@render notice?.()}
		{#if copyText}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<CopyButton
							{...props}
							text={copyText}
							delay={2000}
							variant="ghost-muted"
							size="icon-sm"
							class="relative -ml-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5"
						/>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content side="bottom">{$t('aria.copy')}</Tooltip.Content>
			</Tooltip.Root>
		{/if}
		{#if onRetry}
			<Button
				variant="ghost"
				size="sm"
				class={[
					'relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5',
					notice && 'max-sm:-ml-2.5'
				]}
				onclick={handleRetry}
			>
				<RotateCcwIcon aria-hidden="true" />
				{$t('chat.action.try_again')}
			</Button>
		{/if}
	</div>
{/if}
