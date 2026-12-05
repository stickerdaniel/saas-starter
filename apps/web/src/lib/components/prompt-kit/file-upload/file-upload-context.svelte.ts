import { Context } from 'runed';

export class FileUploadContext {
	isDragging = $state(false);
	inputRef = $state<HTMLInputElement | null>(null);
	multiple: boolean;
	disabled: boolean;

	constructor(multiple: boolean = true, disabled: boolean = false) {
		this.multiple = $state(multiple);
		this.disabled = $state(disabled);
	}
}

export const fileUploadContext = new Context<FileUploadContext>('file-upload');
