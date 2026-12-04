<script lang="ts">
	import Button from '@repo/ui/src/components/ui/button/button.svelte';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '@repo/ui/src/components/ui/card/index.ts';
	import Check from '@lucide/svelte/icons/check';
	import { useCustomer, useAutumnOperation } from '@stickerdaniel/convex-autumn-svelte/sveltekit';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { useSearchParams } from 'runed/kit';
	import { pricingParamsSchema } from '#lib/schemas/pricing-params.js';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { useBillingCheckout } from '#lib/components/billing/index.js';
	import type { PublicPlan, PublicPricing } from '#lib/server/pricing.js';

	let { pricing }: { pricing: PublicPricing } = $props();

	// Keep both objects: their customer and isAuthenticated are live getters, and
	// destructuring them would freeze the values read during setup.
	const autumn = useCustomer();
	const billingCheckout = useBillingCheckout();
	const billingUsable = $derived(billingCheckout.isUsable);
	const portalOperation = useAutumnOperation(autumn.openBillingPortal);
	const auth = useAuth();

	// Get URL params for checkout flow
	const params = useSearchParams(pricingParamsSchema, {
		pushHistory: false // Don't create history entries for param changes
	});

	// Check current subscription status
	const isPro = $derived(
		billingUsable && (autumn.customer?.products?.some((p) => p.id === 'pro') ?? false)
	);
	const isFree = $derived(billingUsable && !isPro);

	// Get translation function
	const { t } = getTranslate();

	// Helper function to get non-empty feature keys for a tier.
	// Hard-coded indices are intentional: a dynamic loop (incrementing until empty)
	// doesn't work because Tolgee wraps ALL output with invisible zero-width Unicode
	// markers in dev/preview mode, making empty-check and key-name comparison fail.
	// We use a fixed upper bound and strip the markers explicitly.
	function getFeatureKeys(tierPath: string): string[] {
		const keys = ['0', '1', '2', '3', '4', '5'];
		return keys.filter((key) => {
			const fullKey = `${tierPath}.${key}`;
			const value = $t(fullKey, { orEmpty: true });
			// Strip zero-width Unicode chars Tolgee adds for in-context editing
			const clean = value?.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim();
			return clean && clean.length > 0 && clean !== fullKey;
		});
	}

	// Get non-empty feature keys for each tier (reactively updates on language change)
	const freeFeatureKeys = $derived(getFeatureKeys('pricing.features.free'));
	const proFeatureKeys = $derived(getFeatureKeys('pricing.features.pro'));
	const enterpriseFeatureKeys = $derived(getFeatureKeys('pricing.features.enterprise'));

	async function handleCheckout(productId: string) {
		if (!billingUsable) {
			haptic.trigger('error');
			toast.error($t('capabilities.billing_unavailable'));
			return;
		}
		// Check authentication first
		if (!auth.isAuthenticated) {
			const redirectUrl = localizedHref('/signin');
			const currentUrl = page.url.pathname;
			// Include checkout param in redirectTo so it's preserved after signin
			const redirectWithCheckout = `${currentUrl}?checkout=${productId}`;
			goto(resolve(`${redirectUrl}?redirectTo=${encodeURIComponent(redirectWithCheckout)}`));
			return;
		}

		// Proceed with checkout for authenticated users
		const successUrl = new URL(localizedHref('/app/community-chat'), page.url.origin);
		successUrl.searchParams.set('upgraded', 'true');
		await billingCheckout.start({ productId, successUrl: successUrl.href });
	}

	async function handleManageBilling() {
		if (!billingUsable) {
			haptic.trigger('error');
			toast.error($t('capabilities.billing_unavailable'));
			return;
		}
		// Return the user to the current page after the portal; without returnUrl
		// Autumn falls back to its org success_url, which defaults to useautumn.com.
		await portalOperation.execute({ returnUrl: window.location.href });
		if (portalOperation.error) {
			haptic.trigger('error');
			toast.error($t('billing.portal_failed'));
			console.error('Billing portal failed:', portalOperation.error);
		}
	}

	// Auto-trigger checkout after signin if checkout param is present
	$effect(() => {
		if (params.checkout && auth.isAuthenticated && billingUsable) {
			handleCheckout(params.checkout);
			// Clean up URL param after triggering checkout
			params.checkout = '';
		}
	});
</script>

{#snippet price({ price }: PublicPlan)}
	<span class="my-3 block text-2xl font-semibold">
		{#if price?.billing === 'recurring'}
			<T keyName="pricing.price" params={{ amount: price.amount, period: price.period }} />
		{:else if price?.billing === 'one_off'}
			<T keyName="pricing.one_off_price" params={{ amount: price.amount }} />
		{:else if price?.billing === 'free'}
			{price.amount}
		{/if}
	</span>
{/snippet}

{#snippet allowance(plan: PublicPlan)}
	{#if plan.communityMessages}
		{@const messages = plan.communityMessages}
		<li class="flex items-center gap-2">
			<Check class="size-3" />
			{#if messages.unlimited}
				<T keyName="pricing.allowance.community_messages_unlimited" />
			{:else if messages.period}
				<T
					keyName="pricing.allowance.community_messages"
					params={{ count: messages.included, period: messages.period }}
				/>
			{:else}
				<T
					keyName="pricing.allowance.community_messages_total"
					params={{ count: messages.included }}
				/>
			{/if}
		</li>
	{/if}
{/snippet}

<section class="py-16 md:py-24">
	<div class="mx-auto max-w-6xl px-6 lg:px-12">
		<div class="mt-12 gap-4 sm:grid sm:grid-cols-2 md:mt-24">
			<div class="sm:w-3/5">
				<h1 class="text-3xl font-bold sm:text-4xl">
					<T keyName="pricing.title" />
				</h1>
			</div>
			<div class="mt-6 sm:mt-0">
				<p>
					<T keyName="pricing.description" />
				</p>
			</div>
		</div>

		<div class="mt-12 grid gap-6 md:mt-24 md:grid-cols-2 lg:grid-cols-3">
			<Card class="row-span-2 grid grid-rows-subgrid">
				<CardHeader class="flex flex-col">
					<CardTitle>
						<T keyName="pricing.tiers.free.name" />
						{#if isFree}
							<span class="ml-2 text-xs font-normal text-muted-foreground">
								<T keyName="pricing.current_plan_badge" />
							</span>
						{/if}
					</CardTitle>

					{@render price(pricing.free)}

					<CardDescription class="flex-1">
						<T keyName="pricing.tiers.free.description" />
					</CardDescription>
					<Button variant="outline" class="mt-4 w-full" disabled>
						<T keyName="pricing.tiers.free.button" />
					</Button>
				</CardHeader>

				<CardContent class="space-y-4 pb-6">
					<hr class="border-dashed" />

					<ul class="list-outside space-y-3 text-sm">
						{@render allowance(pricing.free)}
						{#each freeFeatureKeys as key (key)}
							<li class="flex items-center gap-2">
								<Check class="size-3" />
								<T keyName="pricing.features.free.{key}" />
							</li>
						{/each}
					</ul>
				</CardContent>
			</Card>

			<Card class="relative row-span-2 grid grid-rows-subgrid overflow-visible">
				<span
					class="absolute inset-x-0 -top-3 mx-auto flex h-6 w-fit items-center rounded-full bg-linear-to-br/increasing from-premium-foreground to-premium-accent px-3 py-1 text-xs font-medium text-premium-accent-foreground ring-1 ring-white/20 ring-offset-1 ring-offset-premium-ring/5 ring-inset"
				>
					<T keyName="pricing.popular_badge" />
				</span>

				<CardHeader class="flex flex-col">
					<CardTitle>
						<T keyName="pricing.tiers.pro.name" />
						{#if isPro}
							<span class="ml-2 text-xs font-normal text-muted-foreground">
								<T keyName="pricing.current_plan_badge" />
							</span>
						{/if}
					</CardTitle>

					{@render price(pricing.pro)}

					<CardDescription class="flex-1">
						<T keyName="pricing.tiers.pro.description" />
					</CardDescription>
					{#if !billingUsable}
						<p class="mt-2 text-sm text-muted-foreground" role="status">
							{$t('capabilities.billing_unavailable')}
						</p>
					{/if}

					{#if isPro}
						<Button
							data-testid="pricing-manage-pro"
							variant="outline"
							class="mt-4 w-full"
							onclick={handleManageBilling}
							disabled={!billingUsable || portalOperation.isLoading}
						>
							{#if portalOperation.isLoading}
								<T keyName="pricing.buttons.loading" />
							{:else}
								<T keyName="pricing.tiers.pro.button_manage" />
							{/if}
						</Button>
					{:else}
						<Button
							data-testid="pricing-checkout-pro"
							class="mt-4 w-full"
							onclick={() => handleCheckout('pro')}
							disabled={!billingUsable || billingCheckout.isLoading}
						>
							{#if billingCheckout.isLoading}
								<T keyName="pricing.tiers.pro.button_loading" />
							{:else}
								<T keyName="pricing.tiers.pro.button" />
							{/if}
						</Button>
					{/if}
				</CardHeader>

				<CardContent class="space-y-4 pb-6">
					<hr class="border-dashed" />

					<ul class="list-outside space-y-3 text-sm">
						{@render allowance(pricing.pro)}
						{#each proFeatureKeys as key (key)}
							<li class="flex items-center gap-2">
								<Check class="size-3" />
								<T keyName="pricing.features.pro.{key}" />
							</li>
						{/each}
					</ul>
				</CardContent>
			</Card>

			<Card class="row-span-2 grid grid-rows-subgrid">
				<CardHeader class="flex flex-col">
					<CardTitle>
						<T keyName="pricing.tiers.enterprise.name" />
					</CardTitle>

					<span class="my-3 block text-2xl font-semibold">
						<T keyName="pricing.tiers.enterprise.price" />
					</span>

					<CardDescription class="flex-1">
						<T keyName="pricing.tiers.enterprise.description" />
					</CardDescription>

					<Button variant="outline" class="mt-4 w-full" href="mailto:sales@example.com">
						<T keyName="pricing.tiers.enterprise.button" />
					</Button>
				</CardHeader>

				<CardContent class="space-y-4 pb-6">
					<hr class="border-dashed" />

					<ul class="list-outside space-y-3 text-sm">
						{#each enterpriseFeatureKeys as key (key)}
							<li class="flex items-center gap-2">
								<Check class="size-3" />
								<T keyName="pricing.features.enterprise.{key}" />
							</li>
						{/each}
					</ul>
				</CardContent>
			</Card>
		</div>
	</div>
</section>
