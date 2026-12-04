<script lang="ts" module>
	import { type VariantProps, tv } from 'tailwind-variants';

	export const badgeVariants = tv({
		base: 'inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium',
		variants: {
			variant: {
				default:
					'bg-primary text-primary-foreground border-transparent dark:bg-zinc-200 dark:text-zinc-900',
				secondary:
					'bg-secondary text-secondary-foreground border-transparent dark:bg-zinc-800 dark:text-zinc-50',
				destructive: 'bg-destructive text-white border-transparent',
				outline: 'text-foreground border-border dark:border-zinc-800 dark:text-zinc-50'
			}
		},
		defaultVariants: {
			variant: 'default'
		}
	});

	export type BadgeVariant = VariantProps<typeof badgeVariants>['variant'];
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import { cn } from '@repo/ui/src/utils.ts';

	let {
		ref = $bindable(null),
		href,
		class: className,
		variant = 'default',
		children,
		...restProps
	}: HTMLAnchorAttributes & {
		ref?: HTMLElement | null;
		variant?: BadgeVariant;
		children?: Snippet;
	} = $props();
</script>

<svelte:element
	this={href ? 'a' : 'span'}
	bind:this={ref}
	data-slot="badge"
	{href}
	class={cn(badgeVariants({ variant }), className)}
	{...restProps}
>
	{@render children?.()}
</svelte:element>
