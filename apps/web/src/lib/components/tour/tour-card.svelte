<script lang="ts">
	import { T, getTranslate } from '@tolgee/svelte';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import type { TourStep } from './tours';

	let {
		ref = $bindable(null),
		steps,
		index,
		onskip,
		onback,
		onnext,
		onfocuschange,
		onkeydown
	}: {
		ref?: HTMLElement | null;
		steps: TourStep[];
		index: number;
		onskip: () => void;
		onback: () => void;
		onnext: () => void;
		onfocuschange: (inside: boolean) => void;
		onkeydown: (event: KeyboardEvent) => void;
	} = $props();

	const { t } = getTranslate();
	const id = $props.id();
	const step = $derived(steps[index]!);
	const last = $derived(index === steps.length - 1);
</script>

<div
	bind:this={ref}
	role="dialog"
	tabindex="-1"
	aria-modal="false"
	aria-labelledby="{id}-title"
	aria-describedby="{id}-body"
	data-testid="tour-card"
	{onkeydown}
	onfocusin={() => onfocuschange(true)}
	onfocusout={(event) => {
		if (event.relatedTarget instanceof Node && !ref?.contains(event.relatedTarget)) {
			onfocuschange(false);
		}
	}}
	class="invisible fixed top-(--tour-top) left-(--tour-left) z-50 w-(--tour-width) rounded-xl bg-popover text-sm text-popover-foreground ring-1 ring-foreground/10 drop-shadow-md before:absolute before:size-2.5 before:rotate-45 before:border-foreground/10 before:bg-popover before:bg-clip-padding data-placement:visible data-[placement=above]:before:-bottom-1.25 data-[placement=above]:before:left-(--tour-arrow) data-[placement=above]:before:border-r data-[placement=above]:before:border-b data-[placement=below]:before:-top-1.25 data-[placement=below]:before:left-(--tour-arrow) data-[placement=below]:before:border-t data-[placement=below]:before:border-l data-[placement=right]:before:top-(--tour-arrow) data-[placement=right]:before:-left-1.25 data-[placement=right]:before:border-b data-[placement=right]:before:border-l"
>
	<div class="flex max-h-(--tour-max-height) flex-col gap-3 overflow-y-auto p-3.5">
		<div class="flex items-center gap-1.5" aria-hidden="true">
			{#each steps as item, position (item.id)}
				<span
					class={[
						'h-1.5 rounded-full',
						position === index ? 'w-4 bg-primary' : 'w-1.5',
						position < index ? 'bg-ring' : position > index && 'bg-border'
					]}
				></span>
			{/each}
		</div>
		<div class="flex flex-col gap-0.5">
			<h2 id="{id}-title" tabindex="-1" class="text-base leading-snug font-semibold outline-none">
				<T keyName={step.title} />
			</h2>
			<p id="{id}-body" class="text-muted-foreground"><T keyName={step.body} /></p>
			<p class="sr-only" aria-live="polite">
				{$t('app.tour.progress', {
					step: index + 1,
					total: steps.length,
					title: $t(step.title)
				})}
			</p>
		</div>
		<div class="flex items-center gap-1.5">
			<Button variant="ghost-muted" size="sm" class="-ml-1.5" onclick={onskip}>
				<T keyName="app.tour.skip" />
			</Button>
			<span class="flex-1"></span>
			{#if index > 0}
				<Button variant="outline" size="icon-sm" aria-label={$t('app.tour.back')} onclick={onback}>
					<ChevronLeftIcon />
				</Button>
			{/if}
			<Button size="sm" onclick={onnext}>
				{#if last}
					<T keyName="app.tour.done" />
				{:else}
					<T keyName="app.tour.next" />
					<ChevronRightIcon />
				{/if}
			</Button>
		</div>
	</div>
</div>
