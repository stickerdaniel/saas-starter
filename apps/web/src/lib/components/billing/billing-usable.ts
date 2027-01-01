import { page } from '$app/state';

export function billingIsUsable(): boolean {
	return page.data.capabilities?.billing.usable === true || page.data.localE2E?.billing === true;
}
