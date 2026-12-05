let reloading = false;

export function markDocumentReload(): void {
	reloading = true;
}

export function documentReloading(): boolean {
	return reloading;
}
