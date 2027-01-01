import type { Snippet } from 'svelte';
import type { ButtonProps } from '#lib/components/ui/button/index.js';
import type { UseClipboard } from '#lib/hooks/use-clipboard.svelte.ts';
import type { HTMLButtonAttributes } from 'svelte/elements';
import type { WithChildren, WithoutChildren } from 'bits-ui';

export type CopyButtonPropsWithoutHTML = WithChildren<
	Pick<ButtonProps, 'size' | 'variant'> & {
		ref?: HTMLButtonElement | null;
		text: string;
		icon?: Snippet<[]>;
		animationDuration?: number;
		/** How long the copied state shows, in ms */
		delay?: number;
		onCopy?: (status: UseClipboard['status']) => void;
	}
>;

export type CopyButtonProps = CopyButtonPropsWithoutHTML &
	WithoutChildren<Omit<HTMLButtonAttributes, 'type'>>;
