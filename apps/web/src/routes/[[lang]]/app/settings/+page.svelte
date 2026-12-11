<script lang="ts">
	import type { PageData } from './$types';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { Separator } from '@repo/ui/src/components/ui/separator/index.ts';
	import * as Tabs from '@repo/ui/src/components/ui/tabs/index.ts';
	import { T, getTranslate } from '@tolgee/svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import * as v from 'valibot';
	import AccountSettings from './account-settings.svelte';
	import PasswordSettings from './password-settings.svelte';
	import EmailSettings from './email-settings.svelte';
	import SecuritySettings from './security-settings.svelte';
	import PrivacySettings from './privacy-settings.svelte';
	import ConnectedAppsSettings from './connected-apps-settings.svelte';
	import OrganizationStatus from './organization-status.svelte';
	import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();

	let user = $derived(data.user);
	const { t } = getTranslate();
	const SETTINGS_TABS = [
		'account',
		'password',
		'email',
		'security',
		'apps',
		...(ORGANIZATION_CONFIG.collaboration ? (['organization'] as const) : [])
	];
	type SettingsTab = (typeof SETTINGS_TABS)[number];
	const DEFAULT_SETTINGS_TAB: SettingsTab = 'account';
	// Read the active tab from page.url, which SvelteKit populates during SSR, so
	// the right tab renders on first paint with no hydration flash; write with
	// goto. useSearchParams reads the URL client-only and would flash the account
	// tab on a deep link. See AGENTS.md "Client-set view state".
	const tabFallback = v.fallback(v.picklist(SETTINGS_TABS), DEFAULT_SETTINGS_TAB);
	const activeTab = $derived(
		v.parse(tabFallback, page.url.searchParams.get('tab') ?? DEFAULT_SETTINGS_TAB)
	);

	function updateTab(value: string) {
		if (value === activeTab) return;
		const url = new URL(page.url.href);
		if (value === DEFAULT_SETTINGS_TAB) url.searchParams.delete('tab');
		else url.searchParams.set('tab', value);
		goto(resolve(url.pathname + url.search), { reset: false });
	}

	// The tab bar can overflow its column on narrow viewports, so keep the active
	// trigger in view on mount and whenever the URL-driven tab changes.
	let tabsScroller = $state<HTMLElement | null>(null);
	$effect(() => {
		// Read activeTab so this re-runs on tab change (and on mount).
		if (!tabsScroller || !activeTab) return;
		tabsScroller
			.querySelector<HTMLElement>('[data-state="active"]')
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	});
</script>

<SEOHead
	title={$t('meta.app.settings.title')}
	description={$t('meta.app.settings.description')}
	noindex
/>

<div class="flex flex-1 flex-col px-4 lg:px-6">
	<div class="mx-auto w-full max-w-3xl flex-1 space-y-6">
		<div>
			<h2 class="text-2xl font-bold tracking-tight">
				<T keyName="settings.title" />
			</h2>
			<p class="text-muted-foreground">
				<T keyName="settings.description" />
			</p>
		</div>

		<Separator />

		<Tabs.Root value={activeTab} onValueChange={updateTab} class="space-y-6">
			<!-- Bleed to the screen edge on mobile so the w-fit pill can scroll; align
			     flush with the max-w-3xl column on lg (page wrapper has px-4 lg:px-6).
			     overflow-y-hidden: overflow-x alone also makes the y axis scrollable,
			     and its 1px overflow would take the first wheel gesture from the page. -->
			<div
				bind:this={tabsScroller}
				class="-mx-4 no-scrollbar scroll-px-4 overflow-x-auto overflow-y-hidden px-4 lg:mx-0 lg:px-0"
			>
				<Tabs.List>
					<Tabs.Trigger value="account">
						<T keyName="settings.tabs.account" />
					</Tabs.Trigger>
					<Tabs.Trigger value="password">
						<T keyName="settings.tabs.password" />
					</Tabs.Trigger>
					<Tabs.Trigger value="email">
						<T keyName="settings.tabs.email" />
					</Tabs.Trigger>
					<Tabs.Trigger value="security">
						<T keyName="settings.tabs.security" />
					</Tabs.Trigger>
					<Tabs.Trigger value="apps">
						<T keyName="settings.tabs.apps" />
					</Tabs.Trigger>
					{#if ORGANIZATION_CONFIG.collaboration}
						<Tabs.Trigger value="organization">
							<T keyName="settings.tabs.organization" />
						</Tabs.Trigger>
					{/if}
				</Tabs.List>
			</div>

			<Tabs.Content value="account" class="space-y-6">
				{#if user}
					<AccountSettings {user} />
				{/if}
				<PrivacySettings />
			</Tabs.Content>

			<Tabs.Content value="password" class="space-y-6">
				<PasswordSettings initialHasPassword={data.hasPassword} />
			</Tabs.Content>

			<Tabs.Content value="email" class="space-y-6">
				{#if user}
					<EmailSettings {user} />
				{/if}
			</Tabs.Content>

			<Tabs.Content value="security" class="space-y-6">
				<SecuritySettings {user} />
			</Tabs.Content>

			<Tabs.Content value="apps" class="space-y-6">
				<ConnectedAppsSettings />
			</Tabs.Content>

			{#if ORGANIZATION_CONFIG.collaboration}
				<Tabs.Content value="organization" class="space-y-6">
					{#if activeTab === 'organization'}
						{#await import('./organization-settings.svelte')}
							<OrganizationStatus status="loading" />
						{:then { default: OrganizationSettings }}
							<OrganizationSettings />
						{:catch}
							<OrganizationStatus status="failed" />
						{/await}
					{/if}
				</Tabs.Content>
			{/if}
		</Tabs.Root>
	</div>
</div>
