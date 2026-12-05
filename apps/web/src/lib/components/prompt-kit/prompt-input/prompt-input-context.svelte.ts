import { Context } from 'runed';

export type PromptInputSchema = {
	isLoading?: boolean;
	value?: string;
	onValueChange?: (value: string) => void;
	maxHeight?: number | string;
	onSubmit?: () => void;
	disabled?: boolean;
};

export class PromptInputClass {
	isLoading: boolean;
	value: string;
	maxHeight: number | string;
	onSubmit: (() => void) | undefined;
	disabled: boolean;
	textareaRef = $state<HTMLTextAreaElement | null>(null);
	onValueChange: ((value: string) => void) | undefined;

	constructor(props: PromptInputSchema) {
		this.isLoading = $state(props.isLoading ?? false);
		this.value = $state(props.value ?? '');
		this.maxHeight = $state(props.maxHeight ?? 240);
		this.onSubmit = $state(props.onSubmit);
		this.disabled = $state(props.disabled ?? false);
		this.onValueChange = $state(props.onValueChange);
	}

	setValue(newValue: string) {
		this.value = newValue;
		this.onValueChange?.(newValue);
	}
}

export const promptInputContext = new Context<PromptInputClass>('prompt-input');
