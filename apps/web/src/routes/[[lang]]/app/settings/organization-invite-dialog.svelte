<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Dialog from '@repo/ui/src/components/ui/dialog/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import * as Select from '@repo/ui/src/components/ui/select/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { refusalText } from '#lib/organizations/refusals.js';
	import { isRole, type OrganizationRole } from '#lib/organizations/roles.js';
	import OrganizationRoleOption from './organization-role-option.svelte';
	import {
		grantableRoles,
		inviteAddresses,
		type OrganizationDetail
	} from './organization-rules.ts';

	let { detail }: { detail: OrganizationDetail } = $props();

	const { t } = getTranslate();
	const client = useConvexClient();
	const id = $props.id();

	let open = $state(false);
	let addresses = $state('');
	let role = $state<OrganizationRole>('member');
	let sending = $state(false);

	const roles = $derived(grantableRoles(detail.role));
	const organizationId = $derived(detail.organization.id);

	async function send(event: SubmitEvent) {
		event.preventDefault();
		const queue = inviteAddresses(addresses);
		if (queue.length === 0 || sending) return;
		sending = true;
		const kept: string[] = [];
		for (const email of queue) {
			try {
				await client.mutation(api.organizations.mutations.invite, { organizationId, email, role });
				toast.success($t('settings.organization.invite.sent', { email }));
			} catch (error) {
				kept.push(email);
				toast.error(
					$t('settings.organization.invite.failed', { email, reason: refusalText($t, error) })
				);
			}
		}
		addresses = kept.join(', ');
		sending = false;
		if (kept.length === 0) open = false;
	}
</script>

<Dialog.Root
	bind:open={
		() => open,
		(value) => {
			if (!sending) open = value;
		}
	}
>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline" size="sm">
				<T keyName="settings.organization.invite.open" />
			</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere">
		<Dialog.Header>
			<Dialog.Title>
				{$t('settings.organization.invite.title', { organization: detail.organization.name })}
			</Dialog.Title>
			<Dialog.Description>
				<T keyName="settings.organization.invite.description" />
			</Dialog.Description>
		</Dialog.Header>
		<form id="{id}-form" onsubmit={send}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="{id}-email">
						<T keyName="settings.organization.invite.email_label" />
					</Field.Label>
					<Input
						id="{id}-email"
						type="text"
						inputmode="email"
						autocomplete="off"
						spellcheck={false}
						bind:value={addresses}
						disabled={sending}
						placeholder={$t('settings.organization.invite.placeholder')}
					/>
				</Field.Field>
				<Field.Field>
					<Field.Label for="{id}-role">
						<T keyName="settings.organization.invite.role_label" />
					</Field.Label>
					<Select.Root
						type="single"
						value={role}
						onValueChange={(value) => {
							if (isRole(value)) role = value;
						}}
					>
						<Select.Trigger
							id="{id}-role"
							class="w-full"
							aria-describedby="{id}-role-hint"
							disabled={sending}
						>
							{$t(`settings.organization.roles.${role}.name`)}
						</Select.Trigger>
						<Select.Content>
							{#each roles as option (option)}
								<Select.Item
									value={option}
									label={$t(`settings.organization.roles.${option}.name`)}
								>
									<OrganizationRoleOption role={option} />
								</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
					<Field.Description id="{id}-role-hint">
						<T keyName={`settings.organization.roles.${role}.description`} />
					</Field.Description>
				</Field.Field>
			</Field.Group>
		</form>
		<Dialog.Footer>
			<Button variant="outline" disabled={sending} onclick={() => (open = false)}>
				<T keyName="settings.organization.members.cancel" />
			</Button>
			<Button type="submit" form="{id}-form" disabled={sending || addresses.trim() === ''}>
				<T keyName="settings.organization.invite.send" />
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
