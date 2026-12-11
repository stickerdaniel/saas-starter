<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import CheckIcon from '@lucide/svelte/icons/check';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as AlertDialog from '@repo/ui/src/components/ui/alert-dialog/index.ts';
	import * as Avatar from '@repo/ui/src/components/ui/avatar/index.ts';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import * as DropdownMenu from '@repo/ui/src/components/ui/dropdown-menu/index.ts';
	import { Badge } from '@repo/ui/src/components/ui/badge/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { refusalText } from '#lib/organizations/refusals.js';
	import { userInitials } from '#lib/utils/user-initials.js';
	import { isRole, type OrganizationRole } from '#lib/organizations/roles.js';
	import OrganizationRoleOption from './organization-role-option.svelte';
	import {
		grantableRoles,
		isManager,
		managesMember,
		type OrganizationDetail,
		type OrganizationMember
	} from './organization-rules.ts';

	let { detail }: { detail: OrganizationDetail } = $props();

	const { t } = getTranslate();
	const client = useConvexClient();

	let removing = $state<OrganizationMember | null>(null);
	let shown = $state<OrganizationMember | null>(null);
	let pending = $state(false);

	const organizationId = $derived(detail.organization.id);
	const roles = $derived(grantableRoles(detail.role));
	const organizationName = $derived(detail.organization.name);

	const roleName = (role: string) =>
		isRole(role) ? $t(`settings.organization.roles.${role}.name`) : role;

	async function changeRole(member: OrganizationMember, role: OrganizationRole) {
		if (member.role === role) return;
		try {
			await client.mutation(api.organizations.mutations.updateMemberRole, {
				organizationId,
				memberId: member.id,
				role
			});
			toast.success(
				$t('settings.organization.members.role_changed', {
					name: member.name,
					role: $t(`settings.organization.roles.${role}.inline`)
				})
			);
		} catch (error) {
			toast.error(refusalText($t, error));
		}
	}

	function askRemove(member: OrganizationMember) {
		shown = member;
		removing = member;
	}

	async function remove() {
		if (!removing) return;
		const member = removing;
		pending = true;
		try {
			await client.mutation(api.organizations.mutations.removeMember, {
				organizationId,
				memberId: member.id
			});
			toast.success($t('settings.organization.members.removed', { name: member.name }));
			removing = null;
		} catch (error) {
			toast.error(refusalText($t, error));
		} finally {
			pending = false;
		}
	}
</script>

{#snippet avatar(member: OrganizationMember, size: 'default' | 'lg')}
	<Avatar.Root {size}>
		<Avatar.Image src={member.image ?? undefined} alt="" referrerpolicy="no-referrer" />
		<Avatar.Fallback>{userInitials(member.name, member.email, 2)}</Avatar.Fallback>
	</Avatar.Root>
{/snippet}

{#snippet roleTrigger(member: OrganizationMember)}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					variant="outline"
					size="sm"
					aria-label={$t('settings.organization.members.role_label', {
						role: roleName(member.role),
						name: member.name
					})}
				>
					{roleName(member.role)}
					<ChevronDownIcon data-icon="inline-end" class="text-muted-foreground" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content side="top" align="end" class="w-64">
			{#each roles as role (role)}
				<DropdownMenu.Item onSelect={() => changeRole(member, role)}>
					<span class="min-w-0 flex-1"><OrganizationRoleOption {role} /></span>
					<span class="flex size-4 items-center justify-center">
						{#if member.role === role}<CheckIcon />{/if}
					</span>
				</DropdownMenu.Item>
			{/each}
			<DropdownMenu.Separator />
			<DropdownMenu.Item variant="destructive" onSelect={() => askRemove(member)}>
				<T keyName="settings.organization.members.remove_item" />
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/snippet}

<Card.Root>
	<Card.Header>
		<Card.Title><T keyName="settings.organization.members.title" /></Card.Title>
		<Card.Description>
			{#if detail.members.length === 1}
				<T keyName="settings.organization.members.description_alone" />
			{:else}
				{$t('settings.organization.members.description', {
					count: detail.members.length,
					organization: organizationName
				})}
			{/if}
		</Card.Description>
	</Card.Header>
	<Card.Content>
		<ul class="flex flex-col divide-y">
			{#each detail.members as member (member.id)}
				{@const own = member.id === detail.memberId}
				{@const managed = managesMember(detail, member)}
				<li class="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
					<div class={['shrink-0', member.closed && 'opacity-50']}>
						<div class="sm:hidden">{@render avatar(member, 'default')}</div>
						<div class="max-sm:hidden">{@render avatar(member, 'lg')}</div>
					</div>
					<div class="min-w-0 flex-1">
						<p class="flex items-center gap-2">
							<span class={['truncate font-medium', member.closed && 'text-muted-foreground']}>
								{member.name}
							</span>
							{#if own}
								<Badge variant="secondary"><T keyName="settings.organization.members.you" /></Badge>
							{/if}
						</p>
						{#if member.closed}
							<p class="truncate text-muted-foreground">
								<T keyName="settings.organization.members.closed" />
							</p>
						{:else if member.email}
							<p class="truncate text-muted-foreground">{member.email}</p>
						{/if}
					</div>
					{#if member.closed && managed}
						<Button
							variant="outline"
							size="sm"
							aria-label={$t('settings.organization.members.remove_label', { name: member.name })}
							onclick={() => askRemove(member)}
						>
							<T keyName="settings.organization.members.remove" />
						</Button>
					{:else if managed}
						{@render roleTrigger(member)}
					{:else if own && isManager(detail.role)}
						<Button
							variant="outline"
							size="sm"
							disabled
							aria-label={$t('settings.organization.members.own_role_label', {
								role: roleName(member.role)
							})}
						>
							{roleName(member.role)}
							<ChevronDownIcon data-icon="inline-end" class="text-muted-foreground" />
						</Button>
					{:else}
						<span class="text-muted-foreground">{roleName(member.role)}</span>
					{/if}
				</li>
			{/each}
		</ul>
	</Card.Content>
</Card.Root>

<AlertDialog.Root
	bind:open={
		() => removing !== null,
		(open) => {
			if (!open && !pending) removing = null;
		}
	}
>
	<AlertDialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere">
		<AlertDialog.Header>
			<AlertDialog.Title>
				{$t('settings.organization.members.remove_title', { name: shown?.name ?? '' })}
			</AlertDialog.Title>
			<AlertDialog.Description>
				{#if shown?.closed}
					<T keyName="settings.organization.members.remove_closed_description" />
				{:else}
					{$t('settings.organization.members.remove_description', {
						name: shown?.name.split(' ')[0] ?? '',
						organization: organizationName
					})}
				{/if}
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel disabled={pending}>
				<T keyName="settings.organization.members.cancel" />
			</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" disabled={pending} onclick={remove}>
				<T keyName="settings.organization.members.remove" />
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
