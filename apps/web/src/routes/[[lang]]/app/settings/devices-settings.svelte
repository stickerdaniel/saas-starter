<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import type { FunctionReturnType } from 'convex/server';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import LaptopIcon from '@lucide/svelte/icons/laptop';
	import MonitorIcon from '@lucide/svelte/icons/monitor';
	import SmartphoneIcon from '@lucide/svelte/icons/smartphone';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as AlertDialog from '@repo/ui/src/components/ui/alert-dialog/index.ts';
	import * as Alert from '@repo/ui/src/components/ui/alert/index.ts';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import * as Item from '@repo/ui/src/components/ui/item/index.ts';
	import { Badge } from '@repo/ui/src/components/ui/badge/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import { impersonationContext } from '#lib/hooks/use-impersonation.svelte.ts';
	import { relativeDay } from '#lib/utils/relative-day.js';
	import { sessionDevice } from '#lib/utils/session-device.js';

	type Device = FunctionReturnType<typeof api.account.devices.list>[number];
	type SignOutResult = FunctionReturnType<typeof api.account.devices.signOut>;

	const ICONS = { phone: SmartphoneIcon, laptop: LaptopIcon, desktop: MonitorIcon };
	const FAILED = 'settings.security.devices.failed';

	const { t } = getTranslate();
	const client = useConvexClient();
	const impersonation = impersonationContext.get();
	const signedIn = useQuery(api.account.devices.list, {});
	const locale = $derived(page.data.lang ?? DEFAULT_LANGUAGE);

	let signedOut = $state.raw<Device[]>([]);
	let pending = $state(false);
	let asking = $state(false);
	let list = $state<HTMLElement>();

	const isSignedIn = ({ sessionId }: Device) =>
		signedIn.data?.some((device) => device.sessionId === sessionId) ?? false;
	const others = $derived(signedIn.data?.filter((device) => !device.isCurrent) ?? []);
	const rows = $derived([
		...(signedIn.data?.filter((device) => device.isCurrent) ?? []),
		...[...others, ...signedOut.filter((device) => !isSignedIn(device))].toSorted(
			(a, b) => b.lastUsedAt - a.lastUsedAt
		)
	]);

	const nameOf = ({ userAgent }: Device) => {
		const { browser, system } = sessionDevice(userAgent);
		if (browser && system) return $t('settings.security.devices.name', { browser, system });
		return browser ?? system ?? $t('settings.security.devices.unknown');
	};

	async function end(devices: Device[], request: () => Promise<SignOutResult>) {
		pending = true;
		const ids = new Set(devices.map((device) => device.sessionId));
		signedOut = [...signedOut.filter((device) => !ids.has(device.sessionId)), ...devices];
		try {
			const result = await request();
			if (result.ok) list?.focus();
			else toast.error($t(FAILED));
		} catch {
			toast.error($t(FAILED));
		} finally {
			pending = false;
		}
	}

	const signOut = (device: Device) =>
		end([device], () =>
			client.mutation(api.account.devices.signOut, { sessionId: device.sessionId })
		);

	async function signOutOthers() {
		await end(others, () => client.mutation(api.account.devices.signOutOthers, {}));
		asking = false;
	}

	// The button that opened the dialog is gone once no other device is left.
	function focusList(event: Event) {
		if (others.length > 0) return;
		event.preventDefault();
		list?.focus();
	}
</script>

{#snippet row(device: Device)}
	{@const name = nameOf(device)}
	{@const Icon = ICONS[sessionDevice(device.userAgent).kind]}
	{@const gone = !isSignedIn(device)}
	<Item.Root variant="outline" class="flex-nowrap">
		<Item.Media variant="icon"><Icon /></Item.Media>
		<Item.Content class="min-w-0">
			<Item.Title>
				<span class={gone ? 'text-muted-foreground' : undefined}>{name}</span>
				{#if device.isCurrent}
					<Badge variant="secondary"><T keyName="settings.security.devices.this_device" /></Badge>
				{/if}
			</Item.Title>
			<Item.Description>
				{#if device.isCurrent}
					<T keyName="settings.security.devices.active_now" />
				{:else if gone}
					<T keyName="settings.security.devices.signed_out" />
				{:else}
					{$t('settings.security.devices.last_used', {
						day: relativeDay(device.lastUsedAt, locale)
					})}
				{/if}
			</Item.Description>
		</Item.Content>
		{#if !device.isCurrent && !gone && !impersonation.isImpersonating}
			<Item.Actions>
				<Button
					variant="outline"
					size="sm"
					disabled={pending}
					aria-label={$t('settings.security.devices.sign_out_label', { device: name })}
					onclick={() => signOut(device)}
				>
					<T keyName="settings.security.devices.sign_out" />
				</Button>
			</Item.Actions>
		{/if}
	</Item.Root>
{/snippet}

<Card.Root>
	<Card.Header>
		<Card.Title><T keyName="settings.security.devices.title" /></Card.Title>
		<Card.Description><T keyName="settings.security.devices.description" /></Card.Description>
	</Card.Header>
	<Card.Content>
		{#if signedIn.error}
			<Alert.Root variant="destructive">
				<Alert.Description><T keyName="settings.security.devices.load_failed" /></Alert.Description>
			</Alert.Root>
		{:else if !signedIn.data}
			<p class="text-sm text-muted-foreground">
				<T keyName="settings.security.devices.loading" />
			</p>
		{:else}
			<div bind:this={list} tabindex="-1" class="space-y-4 outline-none">
				<Item.Group class="gap-2">
					{#each rows as device (device.sessionId)}
						{@render row(device)}
					{/each}
				</Item.Group>
				{#if others.length > 0 && !impersonation.isImpersonating}
					<div class="flex justify-end">
						<Button
							variant="outline"
							class="max-sm:w-full"
							disabled={pending}
							onclick={() => (asking = true)}
						>
							<T keyName="settings.security.devices.sign_out_others" />
						</Button>
					</div>
				{/if}
			</div>
		{/if}
	</Card.Content>
</Card.Root>

<AlertDialog.Root
	bind:open={
		() => asking,
		(open) => {
			if (open || !pending) asking = open;
		}
	}
>
	<AlertDialog.Content onCloseAutoFocus={focusList}>
		<AlertDialog.Header>
			<AlertDialog.Title><T keyName="settings.security.devices.confirm_title" /></AlertDialog.Title>
			<AlertDialog.Description>
				<T keyName="settings.security.devices.confirm_description" />
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel disabled={pending}>
				<T keyName="settings.security.devices.cancel" />
			</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" disabled={pending} onclick={signOutOthers}>
				<T keyName="settings.security.devices.sign_out_others" />
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
