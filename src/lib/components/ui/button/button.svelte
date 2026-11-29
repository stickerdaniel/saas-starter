<script lang="ts" module>
	import { cn, twMergeConfig, type WithElementRef } from '#lib/utils.js';
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
	import { type VariantProps, tv } from 'tailwind-variants';

	export const buttonVariants = tv(
		{
			base: "focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-md border border-transparent bg-clip-padding text-sm font-medium focus-visible:ring-3 active:not-aria-[haspopup]:translate-y-px aria-invalid:ring-3 [&_svg:not([class*='size-'])]:size-4 group/button inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-control-colors motion-reduce:transition-non-spatial outline-hidden select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
			variants: {
				variant: {
					default: 'bg-primary text-primary-foreground hover:bg-primary/80',
					'default-muted': 'bg-primary text-primary-foreground opacity-50 hover:bg-primary/80',
					outline:
						'border-border bg-background hover:bg-muted hover:text-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 aria-expanded:bg-muted aria-expanded:text-foreground shadow-xs',
					secondary:
						'bg-secondary text-secondary-foreground hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
					ghost:
						'hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 aria-expanded:bg-muted aria-expanded:text-foreground',
					destructive:
						'bg-destructive/10 hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/20 text-destructive focus-visible:border-destructive/40 dark:hover:bg-destructive/30',
					link: 'text-primary underline-offset-4 hover:underline',
					'ghost-muted':
						'hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 aria-expanded:bg-muted aria-expanded:text-foreground text-muted-foreground',
					// The important hover tint keeps its priority over the ghost dark hover.
					'ghost-tint':
						'hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 aria-expanded:bg-muted aria-expanded:text-foreground hover:!bg-muted-foreground/10',
					'outline-warning':
						'border-border bg-background hover:bg-muted text-warning hover:text-warning dark:bg-input/30 dark:border-input dark:hover:bg-input/50 aria-expanded:bg-muted aria-expanded:text-foreground shadow-xs'
				},
				size: {
					default:
						'h-9 gap-1.5 px-2.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
					xs: "h-6 gap-1 rounded-[min(var(--radius-md),8px)] px-2 text-xs in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
					sm: 'h-8 gap-1 rounded-[min(var(--radius-md),10px)] px-2.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5',
					lg: 'h-10 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3',
					icon: 'size-9',
					'icon-xs':
						"size-6 rounded-[min(var(--radius-md),8px)] in-data-[slot=button-group]:rounded-md [&_svg:not([class*='size-'])]:size-3",
					'icon-sm':
						'size-8 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-md',
					'icon-lg': 'size-10',
					launcher: 'size-12 rounded-xl',
					// The 28px marketing footer links and the admin clear-filter actions keep
					// sm's radius and icon insets.
					footer:
						'h-7 px-2.5 text-xs gap-1 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5',
					filter:
						'h-8 px-2 gap-1 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5'
				},
				// Declared after size so the pill radius replaces a size's radius.
				shape: {
					default: '',
					pill: 'rounded-full',
					row: 'rounded-none bg-clip-border focus-visible:border-transparent focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-3 focus-visible:outline-current'
				},
				justify: {
					center: '',
					start: 'justify-start'
				},
				// tokens.css animates the chevron of a t-learn button on hover and focus.
				affordance: {
					none: '',
					'learn-more': 't-learn'
				}
			},
			defaultVariants: {
				variant: 'default',
				size: 'default',
				shape: 'default',
				justify: 'center',
				affordance: 'none'
			}
		},
		{ twMergeConfig }
	);

	export type ButtonVariant = VariantProps<typeof buttonVariants>['variant'];
	export type ButtonSize = VariantProps<typeof buttonVariants>['size'];
	export type ButtonShape = VariantProps<typeof buttonVariants>['shape'];
	export type ButtonJustify = VariantProps<typeof buttonVariants>['justify'];
	export type ButtonAffordance = VariantProps<typeof buttonVariants>['affordance'];

	export type ButtonProps = WithElementRef<HTMLButtonAttributes> &
		WithElementRef<HTMLAnchorAttributes> & {
			variant?: ButtonVariant;
			size?: ButtonSize;
			shape?: ButtonShape;
			justify?: ButtonJustify;
			affordance?: ButtonAffordance;
		};
</script>

<script lang="ts">
	let {
		class: className,
		variant = 'default',
		size = 'default',
		shape = 'default',
		justify = 'center',
		affordance = 'none',
		ref = $bindable(null),
		href = undefined,
		type = 'button',
		disabled,
		children,
		...restProps
	}: ButtonProps = $props();
</script>

{#if href}
	<!-- eslint-disable svelte/no-navigation-without-resolve -->
	<a
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size, shape, justify, affordance }), className)}
		href={disabled ? undefined : href}
		aria-disabled={disabled}
		role={disabled ? 'link' : undefined}
		tabindex={disabled ? -1 : undefined}
		{...restProps}
	>
		{@render children?.()}
	</a>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
{:else}
	<button
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size, shape, justify, affordance }), className)}
		{type}
		{disabled}
		{...restProps}
	>
		{@render children?.()}
	</button>
{/if}
