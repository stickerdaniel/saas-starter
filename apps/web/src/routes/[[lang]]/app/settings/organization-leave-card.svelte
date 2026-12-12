<script lang="ts">
	import type { Snippet } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as AlertDialog from '@repo/ui/src/components/ui/alert-dialog/index.ts';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { refusalText } from '#lib/organizations/refusals.js';
	import { leaveBlocked, type OrganizationDetail } from './organization-rules.ts';

	let { detail }: { detail: OrganizationDetail } = $props();

	const { t } = getTranslate();
	const client = useConvexClient();

	let confirming = $state<'leave' | 'delete' | null>(null);
	let shown = $state<'leave' | 'delete'>('leave');
	let pending = $state(false);

	const organization = $derived(detail.organization);
	const blocked = $derived(leaveBlocked(detail));
	const counts = $derived({
		organization: detail.organization.name,
		members: detail.members.length,
		invitations: detail.invitations.length
	});

	function ask(action: 'leave' | 'delete') {
		shown = action;
		confirming = action;
	}

	async function confirm() {
		if (!confirming) return;
		const action = confirming;
		const name = organization.name;
		pending = true;
		try {
			const args = { organizationId: organization.id };
			if (action === 'leave') {
				await client.mutation(api.organizations.mutations.leave, args);
				toast.success($t('settings.organization.leave.done', { organization: name }));
			} else {
				await client.mutation(api.organizations.mutations.remove, args);
				toast.success($t('settings.organization.delete.done', { organization: name }));
			}
			confirming = null;
		} catch (error) {
			toast.error(refusalText($t, error));
		} finally {
			pending = false;
		}
	}
</script>

{#snippet row(title: string, description: string, action: Snippet)}
	<div
		class="flex flex-col items-end gap-3 py-5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-6"
	>
		<div class="w-full min-w-0 sm:flex-1">
			<p class="font-medium">{title}</p>
			<p class="text-muted-foreground">{description}</p>
		</div>
		{@render action()}
	</div>
{/snippet}

{#snippet leaveButton()}
	<Button variant="outline" disabled={blocked} onclick={() => ask('leave')}>
		<T keyName="settings.organization.leave.button" />
	</Button>
{/snippet}

{#snippet deleteButton()}
	<Button variant="destructive" onclick={() => ask('delete')}>
		<T keyName="settings.organization.delete.button" />
	</Button>
{/snippet}

<Card.Root>
	<Card.Content>
		<div class="flex flex-col divide-y">
			{@render row(
				$t('settings.organization.leave.title'),
				blocked
					? $t('settings.organization.leave.blocked')
					: $t('settings.organization.leave.description'),
				leaveButton
			)}
			{#if detail.role === 'owner'}
				{@render row(
					$t('settings.organization.delete.title'),
					$t('settings.organization.delete.description', counts),
					deleteButton
				)}
			{/if}
		</div>
	</Card.Content>
</Card.Root>

<AlertDialog.Root
	bind:open={
		() => confirming !== null,
		(open) => {
			if (!open && !pending) confirming = null;
		}
	}
>
	<AlertDialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere">
		<AlertDialog.Header>
			<AlertDialog.Title>
				{shown === 'leave'
					? $t('settings.organization.leave.dialog_title', { organization: organization.name })
					: $t('settings.organization.delete.dialog_title', { organization: organization.name })}
			</AlertDialog.Title>
			<AlertDialog.Description>
				{shown === 'leave'
					? $t('settings.organization.leave.dialog_description')
					: $t('settings.organization.delete.dialog_description', counts)}
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel disabled={pending}>
				<T keyName="settings.organization.members.cancel" />
			</AlertDialog.Cancel>
			<AlertDialog.Action
				variant={shown === 'leave' ? 'default' : 'destructive'}
				disabled={pending}
				onclick={confirm}
			>
				{shown === 'leave'
					? $t('settings.organization.leave.confirm')
					: $t('settings.organization.delete.confirm')}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
