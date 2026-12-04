<script lang="ts" module>
	import { type VariantProps, tv } from 'tailwind-variants';

	export const buttonVariants = tv({
		base: 'block text-center shrink-0 overflow-hidden rounded-md text-sm font-medium whitespace-nowrap',
		variants: {
			// The primary button inverts in dark mode the same way --primary does in
			// the .dark block of src/lib/components/ui/tokens.css: a zinc-900 button on a
			// zinc-900 card would be unreadable. The destructive variant keeps its
			// red fill and white label, which carry in both schemes.
			variant: {
				default:
					'bg-primary text-primary-foreground shadow-2xs dark:bg-zinc-200 dark:text-zinc-900',
				destructive: 'bg-destructive text-white shadow-2xs',
				outline:
					'bg-background text-foreground border shadow-2xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50',
				secondary:
					'bg-secondary text-secondary-foreground shadow-2xs dark:bg-zinc-800 dark:text-zinc-50',
				ghost: 'text-foreground dark:text-zinc-50',
				link: 'text-primary underline underline-offset-4 dark:text-zinc-200'
			},
			size: {
				default: 'h-9 px-4 py-2',
				sm: 'h-8 gap-1.5 rounded-md px-3',
				lg: 'h-10 rounded-md px-6',
				icon: 'size-9'
			}
		},
		defaultVariants: {
			variant: 'default',
			size: 'default'
		}
	});

	export type ButtonVariant = VariantProps<typeof buttonVariants>['variant'];
	export type ButtonSize = VariantProps<typeof buttonVariants>['size'];

	export type ButtonProps = {
		ref?: HTMLElement | null;
		variant?: ButtonVariant;
		size?: ButtonSize;
		href?: string;
		target?: string;
		class?: string;
	};
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import { cn } from '@repo/ui/src/utils.ts';

	let {
		ref = $bindable(null),
		variant = 'default',
		size = 'default',
		href = '#',
		target = '_blank',
		class: className,
		children,
		...restProps
	}: ButtonProps & HTMLAnchorAttributes & { children?: Snippet } = $props();
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- emails link to absolute URLs -->
<a
	bind:this={ref}
	data-slot="button"
	{href}
	{target}
	class={cn(buttonVariants({ variant, size }), className)}
	{...restProps}
>
	{@render children?.()}
</a>
