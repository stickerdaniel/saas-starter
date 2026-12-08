<script lang="ts" module>
	import type { AdminUserData, UserRole } from '@repo/backend/confect/admin/types.ts';

	export type ActionEvent =
		| { type: 'impersonate'; userId: string }
		| { type: 'openRoleDialog'; user: AdminUserData; role: UserRole }
		| { type: 'openBanDialog'; user: AdminUserData }
		| { type: 'openUnbanDialog'; user: AdminUserData }
		| { type: 'openRevokeDialog'; user: AdminUserData }
		| { type: 'openCloseDialog'; user: AdminUserData }
		| { type: 'openReopenDialog'; user: AdminUserData };
</script>

<script lang="ts">
	import * as DropdownMenu from '@repo/ui/src/components/ui/dropdown-menu/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import UserBanMenuItem from '@repo/ui/src/components/ui/owned/user-ban-menu-item.svelte';
	import DotsVerticalIcon from '@lucide/svelte/icons/ellipsis-vertical';
	import UserCheckIcon from '@lucide/svelte/icons/user-check';
	import UserOffIcon from '@lucide/svelte/icons/user-x';
	import LogoutIcon from '@lucide/svelte/icons/log-out';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import CheckIcon from '@lucide/svelte/icons/check';
	import UserRoundXIcon from '@lucide/svelte/icons/user-round-x';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { T } from '@tolgee/svelte';
	import { USER_ROLES } from '@repo/backend/confect/admin/types.ts';
	import { getAdminViewerId } from '../viewer-context';
	import { getUserActionHandler } from './user-actions-context';
	import { reopenAvailableAt } from '@repo/backend/confect/account/reopenCooldown.ts';
	import { formatReopenTime } from './account-outcomes';

	type Props = {
		user: AdminUserData;
		lang: string;
	};

	let { user, lang }: Props = $props();

	// Get current viewer ID from context to prevent self-modification
	const currentUserId = getAdminViewerId();

	// Get action handler from context
	const onAction = getUserActionHandler();

	const isCurrentUser = $derived(currentUserId === user.id);
	const closedAt = $derived(typeof user.closedAt === 'number' ? user.closedAt : null);

	let cooldownOver = $state(false);
	const canReopen = $derived(closedAt !== null && cooldownOver);

	$effect(() => {
		if (closedAt === null) return;
		const wait = reopenAvailableAt(closedAt) - Date.now();
		cooldownOver = wait <= 0;
		if (wait <= 0) return;
		const timer = setTimeout(() => (cooldownOver = true), wait);
		return () => clearTimeout(timer);
	});

	function handleImpersonate() {
		haptic.trigger('light');
		onAction({ type: 'impersonate', userId: user.id });
	}

	function handleSetRole(role: UserRole) {
		haptic.trigger('light');
		onAction({ type: 'openRoleDialog', user, role });
	}

	function handleBan() {
		haptic.trigger('warning');
		onAction({ type: 'openBanDialog', user });
	}

	function handleUnban() {
		haptic.trigger('light');
		onAction({ type: 'openUnbanDialog', user });
	}

	function handleRevoke() {
		haptic.trigger('warning');
		onAction({ type: 'openRevokeDialog', user });
	}

	function handleClose() {
		haptic.trigger('warning');
		onAction({ type: 'openCloseDialog', user });
	}

	function handleReopen() {
		haptic.trigger('light');
		onAction({ type: 'openReopenDialog', user });
	}
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button variant="ghost" size="icon" data-testid="admin-users-row-actions" {...props}>
				<DotsVerticalIcon class="size-4" />
				<span class="sr-only"><T keyName="admin.users.menu_open" /></span>
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end" class="w-48">
		{#if closedAt === null}
			<DropdownMenu.Item onclick={handleImpersonate} data-testid="admin-users-action-impersonate">
				<UserCheckIcon class="mr-2 size-4" />
				<T keyName="admin.actions.impersonate" />
			</DropdownMenu.Item>
			{#if !isCurrentUser}<DropdownMenu.Separator />{/if}
		{/if}
		<!-- Role management submenu - hidden for current user -->
		{#if !isCurrentUser}
			<DropdownMenu.Sub>
				<DropdownMenu.SubTrigger data-testid="admin-users-action-set-role">
					<ShieldIcon class="mr-2 size-4" />
					<T keyName="admin.actions.set_role" />
				</DropdownMenu.SubTrigger>
				<DropdownMenu.SubContent>
					{#each USER_ROLES as role (role)}
						<DropdownMenu.Item
							onclick={() => handleSetRole(role)}
							disabled={user.role === role}
							data-testid="admin-users-action-role-{role}"
						>
							{role}
							{#if user.role === role}
								<CheckIcon class="ml-2 size-4" />
							{/if}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.SubContent>
			</DropdownMenu.Sub>
		{/if}
		<DropdownMenu.Separator />
		{#if closedAt === null && user.banned}
			<DropdownMenu.Item onclick={handleUnban} data-testid="admin-users-action-unban">
				<UserCheckIcon class="mr-2 size-4" />
				<T keyName="admin.actions.unban" />
			</DropdownMenu.Item>
		{:else if closedAt === null}
			<UserBanMenuItem onclick={handleBan} data-testid="admin-users-action-ban">
				<UserOffIcon class="mr-2 size-4" />
				<T keyName="admin.actions.ban" />
			</UserBanMenuItem>
		{/if}
		<DropdownMenu.Item onclick={handleRevoke} data-testid="admin-users-action-revoke-sessions">
			<LogoutIcon class="mr-2 size-4" />
			<T keyName="admin.actions.revoke_sessions" />
		</DropdownMenu.Item>
		{#if closedAt !== null}
			<DropdownMenu.Separator />
			<DropdownMenu.Item
				onclick={handleReopen}
				disabled={!canReopen}
				data-testid="admin-users-action-reopen-account"
			>
				<Undo2Icon class="mr-2 size-4" />
				<div class="flex flex-col">
					<T keyName="admin.actions.reopen_account" />
					{#if !canReopen}
						<span
							class="text-xs text-muted-foreground"
							data-testid="admin-users-reopen-available-at"
						>
							<T
								keyName="admin.actions.reopen_available_at"
								params={{ time: formatReopenTime(closedAt, lang) }}
							/>
						</span>
					{/if}
				</div>
			</DropdownMenu.Item>
		{:else if !isCurrentUser}
			<DropdownMenu.Separator />
			<UserBanMenuItem onclick={handleClose} data-testid="admin-users-action-close-account">
				<UserRoundXIcon class="mr-2 size-4" />
				<T keyName="admin.actions.close_account" />
			</UserBanMenuItem>
		{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
