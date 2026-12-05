<script lang="ts" module>
	import type { AdminUserData } from '@repo/backend/confect/admin/types.ts';
	import type { Refusal } from './account-outcomes';

	export type AccountDialogState = {
		kind: 'close' | 'reopen';
		user: AdminUserData;
		refusal: Refusal | null;
		pending: boolean;
	};
</script>

<script lang="ts">
	import * as AlertDialog from '@repo/ui/src/components/ui/alert-dialog/index.ts';
	import * as Alert from '@repo/ui/src/components/ui/alert/index.ts';
	import { getTranslate } from '@tolgee/svelte';
	import { REOPEN_COOLDOWN_MS } from '@repo/backend/confect/account/reopenCooldown.ts';
	import UserAvatar from '#lib/components/user-avatar.svelte';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import PlugIcon from '@lucide/svelte/icons/plug';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import ClockIcon from '@lucide/svelte/icons/clock';
	import CreditCardIcon from '@lucide/svelte/icons/credit-card';
	import { formatReopenTime, isBanActive } from './account-outcomes';
	import { reopenAvailableAt } from '@repo/backend/confect/account/reopenCooldown.ts';

	type Props = {
		open: boolean;
		dialog: AccountDialogState | null;
		/** The target's row as the users list holds it now, which can be newer than the dialog's. */
		liveUser: AdminUserData | undefined;
		lang: string;
		onConfirm: () => void;
	};

	let { open = $bindable(), dialog, liveUser, lang, onConfirm }: Props = $props();

	const { t } = getTranslate();

	const name = $derived(dialog ? dialog.user.name || dialog.user.email : '');
	const blocked = $derived(dialog?.refusal?.kind === 'subscription');

	const refusalText = $derived.by(() => {
		const refusal = dialog?.refusal;
		if (!refusal || refusal.kind === 'subscription') return undefined;
		if (refusal.kind === 'message') return $t(refusal.key);
		const closedAt = liveUser?.closedAt;
		return typeof closedAt === 'number' && reopenAvailableAt(closedAt) > Date.now()
			? $t('admin.users.errors.reopen_too_early', { time: formatReopenTime(closedAt, lang) })
			: $t('admin.users.errors.reopen_not_yet');
	});

	function blockWhilePending(event: Event) {
		if (dialog?.pending) event.preventDefault();
	}
</script>

<AlertDialog.Root bind:open>
	<AlertDialog.Content
		onEscapeKeydown={blockWhilePending}
		onInteractOutside={blockWhilePending}
		data-testid="admin-account-dialog"
	>
		{#if dialog}
			<form
				onsubmit={(event) => {
					event.preventDefault();
					onConfirm();
				}}
				class="flex flex-col gap-4"
			>
				<AlertDialog.Header>
					<AlertDialog.Title>
						{$t(dialog.kind === 'close' ? 'admin.dialog.close_title' : 'admin.dialog.reopen_title')}
					</AlertDialog.Title>
				</AlertDialog.Header>
				<div class="flex items-center gap-3 rounded-lg border bg-muted/40 p-3">
					<UserAvatar
						name={dialog.user.name}
						email={dialog.user.email}
						image={dialog.user.image}
						fallbackSize="xs"
					/>
					<div class="min-w-0 text-sm">
						<div class="truncate font-medium">{name}</div>
						<div class="truncate text-muted-foreground">{dialog.user.email}</div>
					</div>
				</div>
				{#if blocked}
					<Alert.Root variant="destructive" data-testid="admin-account-dialog-subscription">
						<CreditCardIcon />
						<Alert.Title>{$t('admin.dialog.subscription_title', { name })}</Alert.Title>
						<Alert.Description>{$t('admin.dialog.subscription_description')}</Alert.Description>
					</Alert.Root>
				{:else if dialog.kind === 'close'}
					<ul class="flex flex-col gap-2.5 text-sm text-muted-foreground">
						<li class="flex gap-2.5">
							<LogOutIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{$t('admin.dialog.close_signed_out', { name })}
						</li>
						<li class="flex gap-2.5">
							<PlugIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{$t('admin.dialog.close_apps')}
						</li>
						<li class="flex gap-2.5">
							<DatabaseIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{$t('admin.dialog.close_data')}
						</li>
						<li class="flex gap-2.5">
							<CreditCardIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{$t('admin.dialog.close_paid_time')}
						</li>
						<li class="flex gap-2.5">
							<ClockIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{$t('admin.dialog.close_reopen', { minutes: REOPEN_COOLDOWN_MS / 60_000 })}
						</li>
					</ul>
				{:else}
					<AlertDialog.Description>
						{$t('admin.dialog.reopen_description', { name })}
					</AlertDialog.Description>
					{#if isBanActive(liveUser ?? dialog.user, Date.now())}
						<p class="text-sm text-destructive" data-testid="admin-account-dialog-ban">
							{$t('admin.dialog.reopen_banned', { name })}
						</p>
					{/if}
				{/if}
				{#if refusalText}
					<p class="text-sm text-destructive" role="alert" data-testid="admin-account-dialog-error">
						{refusalText}
					</p>
				{/if}
				<AlertDialog.Footer>
					<AlertDialog.Cancel
						type="button"
						disabled={dialog.pending}
						data-testid="admin-account-dialog-cancel"
					>
						{$t(blocked ? 'admin.dialog.dismiss' : 'common.cancel')}
					</AlertDialog.Cancel>
					{#if !blocked}
						<AlertDialog.Action
							type="submit"
							variant={dialog.kind === 'close' ? 'destructive' : 'default'}
							disabled={dialog.pending}
							aria-busy={dialog.pending}
							data-testid="admin-account-dialog-confirm"
						>
							{$t(
								dialog.kind === 'close'
									? 'admin.dialog.close_confirm'
									: 'admin.dialog.reopen_confirm'
							)}
						</AlertDialog.Action>
					{/if}
				</AlertDialog.Footer>
			</form>
		{/if}
	</AlertDialog.Content>
</AlertDialog.Root>
