import { useCustomer, useAutumnOperation } from '@stickerdaniel/convex-autumn-svelte/sveltekit';
import { getTranslate } from '@tolgee/svelte';
import { toast } from 'svelte-sonner';
import { get } from 'svelte/store';
import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
import { billingIsUsable } from './billing-usable.ts';

export function useBillingPortal() {
	const autumn = useCustomer();
	const operation = useAutumnOperation(autumn.openBillingPortal);
	const { t } = getTranslate();

	function refuse(key: 'capabilities.billing_unavailable' | 'billing.portal_failed'): void {
		haptic.trigger('error');
		toast.error(get(t)(key));
	}

	return {
		get isUsable(): boolean {
			return billingIsUsable();
		},
		get isLoading(): boolean {
			return operation.isLoading;
		},
		async open(): Promise<void> {
			if (!billingIsUsable()) return refuse('capabilities.billing_unavailable');
			haptic.trigger('light');
			await operation.execute({ returnUrl: window.location.href });
			if (!operation.error) return;
			refuse('billing.portal_failed');
			console.error('Billing portal failed:', operation.error);
		}
	};
}
