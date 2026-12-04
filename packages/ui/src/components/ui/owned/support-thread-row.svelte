<script lang="ts">
	import { Button, type ButtonProps } from '#lib/components/ui/button/index.js';
	import { cn } from '#lib/utils.js';

	type Props = Omit<ButtonProps, 'variant' | 'size' | 'shape' | 'justify' | 'affordance'>;

	let { ref = $bindable(null), class: className, ...restProps }: Props = $props();
</script>

<!-- A customer's conversation in the support widget. The list and the open conversation
     are separate views, so a row has no selected state, unlike the admin inbox rows. -->
<div
	class="relative inset-ring-(length:--ring-space) inset-ring-transparent transition-shadow duration-150 hover:inset-ring-muted-foreground/10"
>
	<Button
		bind:ref
		variant="ghost-tint"
		shape="row"
		class={cn(
			'flex h-auto w-full items-center justify-start gap-3 text-left font-normal whitespace-normal shadow-none transition-colors duration-150',
			className
		)}
		{...restProps}
	/>
</div>

<style>
	div {
		--ring-space: 0px;
		padding: var(--ring-space);
	}

	div:has(> :global(:focus-visible)) {
		--ring-space: 4px;
	}

	div > :global([data-slot='button']) {
		translate: none;
		padding: calc(var(--spacing) * 4 - var(--ring-space))
			calc(var(--spacing) * 5 - var(--ring-space));
	}

	div > :global(:focus-visible)::after {
		position: absolute;
		inset: 0;
		content: '';
	}
</style>
