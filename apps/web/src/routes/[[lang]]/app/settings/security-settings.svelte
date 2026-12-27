<script module lang="ts">
	// Outlives the page, so a passkey stays hidden when its list loads again while the
	// removal waits, and an undo still brings it back.
	let removed = $state<string[]>([]);
</script>

<script lang="ts">
	import { TruncatedText } from '@repo/ui/src/components/ui/truncated-text/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import PasskeyDeleteButton from '@repo/ui/src/components/ui/owned/passkey-delete-button.svelte';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import * as Alert from '@repo/ui/src/components/ui/alert/index.ts';
	import * as Item from '@repo/ui/src/components/ui/item/index.ts';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { toast } from 'svelte-sonner';
	import { T, getTranslate } from '@tolgee/svelte';
	import { page } from '$app/state';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import KeyIcon from '@lucide/svelte/icons/key-round';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import type { Passkey } from '@better-auth/passkey';
	import { getAuthErrorKey } from '#lib/utils/auth-messages.js';
	import { beforeAuthChange } from '#lib/utils/before-auth-change.js';
	import { getPasskeyDevice } from '#lib/utils/passkey-device.js';
	import { addPasskey, suggestPasskeyName } from '#lib/components/auth/passkey-registration.js';
	import { IsMounted } from 'runed';

	let { user }: { user: { name?: string | null } | null } = $props();

	const { t } = getTranslate();
	const mounted = new IsMounted();
	const device = $derived(getPasskeyDevice(mounted.current ? navigator : undefined));
	const suggestedName = $derived(suggestPasskeyName($t, user?.name, device));

	let stored = $state<Passkey[]>([]);
	const passkeys = $derived(stored.filter(({ id }) => !removed.includes(id)));
	let isLoading = $state(false);
	let isAdding = $state(false);
	let editedName = $state<string | undefined>();
	const newPasskeyName = $derived(editedName ?? suggestedName);
	let error = $state('');

	// Load passkeys on mount
	$effect(() => {
		loadPasskeys();
	});

	async function loadPasskeys() {
		isLoading = true;
		try {
			const { oauthAuthClient } = await import('#lib/auth-client-oauth.js');
			const { data, error: err } = await oauthAuthClient.passkey.listUserPasskeys();
			if (err) {
				error = getAuthErrorKey(err, 'auth.messages.passkey_load_failed');
			} else {
				stored = data ?? [];
			}
		} catch {
			error = 'auth.messages.passkey_load_failed';
		} finally {
			isLoading = false;
		}
	}

	async function handleAddPasskey() {
		isAdding = true;
		error = '';

		try {
			const result = await addPasskey(newPasskeyName.trim() || suggestedName);

			if (result.ok) {
				haptic.trigger('medium');
				toast.success($t('auth.messages.passkey_added'));
				editedName = undefined;
				await loadPasskeys();
			} else {
				error = getAuthErrorKey(result.error, 'auth.messages.passkey_add_failed');
				haptic.trigger('error');
				toast.error($t(error));
			}
		} finally {
			isAdding = false;
		}
	}

	function handleDeletePasskey(id: string) {
		removed.push(id);
		// Loaded before the page closes: a closing page finishes no import, so no request follows it.
		const authClient = import('#lib/auth-client-oauth.js');
		const waiting = new AbortController();
		let removal: Promise<void> | undefined;

		const restore = () => (removed = removed.filter((other) => other !== id));

		const sendRemoval = async () => {
			try {
				const { oauthAuthClient } = await authClient;
				const { error: err } = await oauthAuthClient.passkey.deletePasskey({
					id,
					fetchOptions: { keepalive: true }
				});
				if (err) {
					toast.error($t(getAuthErrorKey(err, 'auth.messages.passkey_delete_failed')));
					restore();
				}
			} catch {
				toast.error($t('auth.messages.passkey_delete_failed'));
				restore();
			} finally {
				waiting.abort();
			}
		};

		const remove = () => (removal ??= sendRemoval());

		haptic.trigger('warning');
		const undoToast = toast($t('auth.messages.passkey_deleted'), {
			duration: 5000,
			action: {
				label: $t('settings.security.passkey_undo'),
				onClick: () => {
					if (removal) return;
					removal = Promise.resolve();
					waiting.abort();
					restore();
				}
			},
			onAutoClose: remove,
			onDismiss: remove
		});

		// A hidden tab holds its toasts open, a closing page is hidden first, and an
		// ending session takes the right to remove the passkey, so the undo ends there.
		const removeNow = () => {
			toast.dismiss(undoToast);
			return remove();
		};
		document.addEventListener(
			'visibilitychange',
			() => {
				if (document.hidden) void removeNow();
			},
			{ signal: waiting.signal }
		);
		beforeAuthChange(removeNow, waiting.signal);
	}

	function formatDate(date: Date): string {
		return new Date(date).toLocaleDateString(page.data.lang ?? DEFAULT_LANGUAGE, {
			year: 'numeric',
			month: 'short',
			day: 'numeric'
		});
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><T keyName="settings.security.title" /></Card.Title>
		<Card.Description><T keyName="settings.security.description" /></Card.Description>
	</Card.Header>
	<Card.Content class="space-y-6">
		<!-- Passkey Info -->
		<Item.Root variant="muted">
			<Item.Media variant="icon">
				<ShieldCheckIcon />
			</Item.Media>
			<Item.Content>
				<Item.Title><T keyName="settings.security.passkey_info_title" /></Item.Title>
				<Item.Description>
					<T keyName="settings.security.passkey_info_description" />
				</Item.Description>
			</Item.Content>
		</Item.Root>

		<!-- Add New Passkey -->
		<div class="space-y-4">
			<h3 class="text-sm font-semibold">
				<T keyName="settings.security.add_passkey_title" />
			</h3>
			<Field.Group>
				<Field.Field>
					<Field.Label class="sr-only" for="passkey-name">
						<T keyName="settings.security.passkey_name_label" />
					</Field.Label>
					<div class="flex gap-2">
						<div class="flex-1">
							<Input
								id="passkey-name"
								type="text"
								value={newPasskeyName}
								oninput={(event) => (editedName = event.currentTarget.value)}
								placeholder={$t('settings.security.passkey.placeholder')}
							/>
						</div>
						<Button onclick={handleAddPasskey} disabled={isAdding}>
							{#if isAdding}
								<T keyName="settings.security.adding" />
							{:else}
								<PlusIcon />
								<T keyName="settings.security.add_button" />
							{/if}
						</Button>
					</div>
					<Field.Description>
						<T keyName="settings.security.add_passkey_helper" />
					</Field.Description>
				</Field.Field>
			</Field.Group>
		</div>

		<!-- Existing Passkeys -->
		<div class="space-y-4">
			<h3 class="text-sm font-semibold">
				<T keyName="settings.security.your_passkeys_title" />
			</h3>

			{#if isLoading}
				<p class="text-sm text-muted-foreground">
					<T keyName="settings.security.loading" />
				</p>
			{:else if passkeys.length === 0}
				<p class="text-sm text-muted-foreground">
					<T keyName="settings.security.no_passkeys" />
				</p>
			{:else}
				<Item.Group>
					{#each passkeys as passkey, index (passkey.id)}
						<Item.Root variant="outline">
							<Item.Media variant="icon">
								<KeyIcon />
							</Item.Media>
							<Item.Content>
								<Item.Title>
									<TruncatedText text={passkey.name || $t('settings.security.passkey.unnamed')} />
								</Item.Title>
								<Item.Description>
									<T keyName="settings.security.created_at" />
									{formatDate(passkey.createdAt)}
								</Item.Description>
							</Item.Content>
							<Item.Actions>
								<PasskeyDeleteButton
									onclick={() => handleDeletePasskey(passkey.id)}
									aria-label={$t('settings.security.delete_passkey')}
								>
									<Trash2Icon class="h-4 w-4" />
								</PasskeyDeleteButton>
							</Item.Actions>
						</Item.Root>
						{#if index !== passkeys.length - 1}
							<Item.Separator />
						{/if}
					{/each}
				</Item.Group>
			{/if}
		</div>

		{#if error}
			<Alert.Root variant="destructive">
				<Alert.Title><T keyName="settings.security.error_title" /></Alert.Title>
				<Alert.Description>
					<T keyName={error} />
				</Alert.Description>
			</Alert.Root>
		{/if}
	</Card.Content>
</Card.Root>
