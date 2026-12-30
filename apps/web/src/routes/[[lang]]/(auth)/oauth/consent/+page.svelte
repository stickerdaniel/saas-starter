<script lang="ts">
	import { onMount } from 'svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import LaptopIcon from '@lucide/svelte/icons/laptop';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import PermissionList from '#lib/components/auth/permission-list.svelte';
	import Logo from '#lib/components/icons/logo.svelte';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { oauthAuthClient } from '#lib/auth-client-oauth.js';
	import {
		capabilitiesAt,
		capabilityKey,
		type CapabilityLevel
	} from '@repo/backend/shared/mcp/capabilities.ts';
	import { consentDestination } from '@repo/backend/shared/mcp/consent-destination.ts';
	import { localizedHref } from '#lib/utils/i18n.js';
	import AuthGate from '../../AuthGate.svelte';

	let { data } = $props();

	const { t } = getTranslate();

	const requested = $derived(
		(page.url.searchParams.get('scope') ?? '').split(' ').filter((scope) => scope !== '')
	);
	const canView = $derived(requested.includes('mcp:read'));
	const offersChoice = $derived(canView && requested.includes('mcp:write'));
	const app = $derived(data.client?.name || $t('mcp.consent.unnamed_app'));
	const destination = $derived(consentDestination(page.url.searchParams));

	const capabilities = [...capabilitiesAt('view'), ...capabilitiesAt('change')];
	const levelKey = {
		view: 'mcp.consent.level.view',
		change: 'mcp.consent.level.change'
	} as const satisfies Record<CapabilityLevel, string>;

	let change = $state(true);
	let pending = $state(false);
	let failed = $state(false);
	let hydrated = $state(false);
	const disabled = $derived(pending || !hydrated);

	onMount(() => {
		hydrated = true;
	});

	const rows = $derived(
		capabilities.map((capability) => {
			const text = $t(capabilityKey(capability));
			const row = { id: capability.tool, text, level: $t(levelKey[capability.level]) };
			if (capability.level === 'view') {
				const lockedLabel = $t('mcp.consent.always_included', { capability: text });
				return { ...row, checked: true, lockedLabel };
			}
			if (offersChoice) return { ...row, checked: change };
			const lockedLabel = $t('mcp.consent.not_requested', { capability: text });
			return { ...row, checked: false, lockedLabel };
		})
	);
	const notes = $derived.by(() => {
		if (destination.kind === 'unknown') return [];
		if (destination.kind === 'device') {
			return [{ icon: LaptopIcon, text: $t('mcp.consent.destination.device') }];
		}
		const text = $t('mcp.consent.destination.hosted', { host: destination.host });
		return [{ icon: GlobeIcon, text }];
	});

	const narrowedScope = $derived(
		offersChoice && !change
			? requested.filter((scope) => scope !== 'mcp:write').join(' ')
			: undefined
	);

	async function respond(accept: boolean) {
		pending = true;
		const scope = accept ? narrowedScope : undefined;
		const result = await oauthAuthClient.oauth2
			.consent({ accept, ...(scope === undefined ? {} : { scope }) })
			.catch(() => null);
		if (result?.error === null) return;
		failed = true;
		pending = false;
	}

	function allow(event: SubmitEvent) {
		event.preventDefault();
		void respond(true);
	}
</script>

<SEOHead
	title={$t('meta.auth.consent.title')}
	description={$t('meta.auth.consent.description')}
	noindex
/>

<AuthPanel>
	<AuthGate>
		<form class="flex min-h-96 flex-col" onsubmit={allow} novalidate>
			<div class="h-1"></div>
			<div class="flex flex-1 flex-col justify-center p-6 md:p-8">
				<Logo class="mb-6 size-6 text-foreground" />
				{#if data.client === null || destination.kind === 'unknown' || failed}
					<div class="flex flex-col gap-2" role={failed ? 'alert' : undefined}>
						<h1 class="text-2xl font-bold"><T keyName="mcp.consent.error_title" /></h1>
						<p class="text-balance text-muted-foreground">
							<T keyName="mcp.consent.error_description" />
						</p>
					</div>
				{:else}
					<div class="flex flex-col gap-8">
						<div class="flex flex-col gap-2">
							<h1 class="text-2xl font-bold wrap-anywhere">{$t('mcp.consent.title', { app })}</h1>
							{#if data.viewer?.email}
								<p class="text-balance text-muted-foreground">
									{$t('mcp.consent.signed_in_as', { email: data.viewer.email })}
								</p>
							{/if}
						</div>
						{#if canView}
							<PermissionList
								label={$t('mcp.consent.permissions')}
								{rows}
								{notes}
								{disabled}
								onchange={(_, checked) => (change = checked)}
							/>
						{:else}
							<p class="text-sm font-medium wrap-anywhere">
								{$t('mcp.consent.no_access', { app })}
							</p>
						{/if}
						<div class="flex flex-wrap-reverse gap-2">
							<Button
								type="button"
								variant="outline"
								class="flex-1"
								{disabled}
								onclick={() => respond(false)}
							>
								<T keyName="mcp.consent.deny" />
							</Button>
							<Button type="submit" class="flex-1" {disabled}>
								<T keyName="mcp.consent.allow" />
							</Button>
						</div>
					</div>
				{/if}
			</div>
		</form>
	</AuthGate>
	{#snippet footer()}
		<T keyName="mcp.consent.footer_before" />
		<a href={resolve(localizedHref('/app/settings?tab=apps'))} class="underline underline-offset-4"
			><T keyName="mcp.consent.footer_link" /></a
		>
		<T keyName="mcp.consent.footer_after" />
	{/snippet}
</AuthPanel>
