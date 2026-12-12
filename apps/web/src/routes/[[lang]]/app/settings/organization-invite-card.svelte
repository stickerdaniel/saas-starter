<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import * as Select from '@repo/ui/src/components/ui/select/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { Separator } from '@repo/ui/src/components/ui/separator/index.ts';
	import { refusalText } from '#lib/organizations/refusals.js';
	import { isRole, type OrganizationRole } from '#lib/organizations/roles.js';
	import OrganizationRoleOption from './organization-role-option.svelte';
	import {
		expiryText,
		grantableRoles,
		inviteAddresses,
		invitationAction,
		type OrganizationDetail,
		type OrganizationInvitation
	} from './organization-rules.ts';

	let { detail, now }: { detail: OrganizationDetail; now: number } = $props();

	const { t } = getTranslate();
	const client = useConvexClient();
	const titleId = $props.id();

	let addresses = $state('');
	let role = $state<OrganizationRole>('member');
	let sending = $state(false);
	let busy = $state<string | null>(null);

	const roles = $derived(grantableRoles(detail.role));
	const organizationId = $derived(detail.organization.id);

	const reason = (error: unknown) => refusalText($t, error);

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
				toast.error($t('settings.organization.invite.failed', { email, reason: reason(error) }));
			}
		}
		addresses = kept.join(', ');
		sending = false;
	}

	async function act(invitation: OrganizationInvitation, run: () => Promise<void>) {
		busy = invitation.id;
		try {
			await run();
		} finally {
			busy = null;
		}
	}

	const revoke = (invitation: OrganizationInvitation) =>
		act(invitation, async () => {
			try {
				await client.mutation(api.organizations.mutations.cancelInvitation, {
					invitationId: invitation.id
				});
				toast.success($t('settings.organization.invitations.revoked', { email: invitation.email }));
			} catch (error) {
				toast.error(reason(error));
			}
		});

	const resend = (invitation: OrganizationInvitation) =>
		act(invitation, async () => {
			const { email } = invitation;
			const captured = invitation.id;
			if (!isRole(invitation.role)) return;
			let invitationId: string;
			try {
				({ invitationId } = await client.mutation(api.organizations.mutations.invite, {
					organizationId,
					email,
					role: invitation.role,
					resend: true
				}));
			} catch (error) {
				toast.error($t('settings.organization.invite.failed', { email, reason: reason(error) }));
				return;
			}
			toast.success($t('settings.organization.invite.sent', { email }));
			if (invitationId === captured) return;
			try {
				await client.mutation(api.organizations.mutations.cancelInvitation, {
					invitationId: captured
				});
			} catch {
				toast.error($t('settings.organization.invitations.cleanup_failed', { email }));
			}
		});

	const inviterName = (invitation: OrganizationInvitation) =>
		detail.members.find((member) => member.userId === invitation.inviterId)?.name;

	const roleInline = (value: string | null) =>
		isRole(value) ? $t(`settings.organization.roles.${value}.inline`) : '';

	function invitedLine(invitation: OrganizationInvitation) {
		const name = inviterName(invitation);
		const roleText = roleInline(invitation.role);
		return name
			? $t('settings.organization.invitations.invited_by', { role: roleText, name })
			: $t('settings.organization.invitations.invited_as', { role: roleText });
	}

	function expiry(invitation: OrganizationInvitation) {
		const text = expiryText(invitation.expiresAt, now);
		return 'count' in text ? $t(text.key, { count: text.count }) : $t(text.key);
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title id={titleId}><T keyName="settings.organization.invite.title" /></Card.Title>
		<Card.Description><T keyName="settings.organization.invite.description" /></Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-6">
		<form class="flex flex-col gap-2 sm:flex-row" onsubmit={send}>
			<Input
				type="text"
				inputmode="email"
				autocomplete="off"
				spellcheck={false}
				bind:value={addresses}
				disabled={sending}
				placeholder={$t('settings.organization.invite.placeholder')}
				aria-label={$t('settings.organization.invite.addresses_label')}
				class="min-w-0 sm:flex-1"
			/>
			<div class="flex gap-2">
				<div class="flex-1 sm:w-32 sm:flex-none">
					<Select.Root
						type="single"
						value={role}
						onValueChange={(value) => {
							if (isRole(value)) role = value;
						}}
					>
						<Select.Trigger
							class="w-full"
							aria-label={$t('settings.organization.invite.role_label')}
							disabled={sending}
						>
							{$t(`settings.organization.roles.${role}.name`)}
						</Select.Trigger>
						<Select.Content align="end">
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
				</div>
				<Button type="submit" disabled={sending || addresses.trim() === ''}>
					<T keyName="settings.organization.invite.send" />
				</Button>
			</div>
		</form>
		{#if detail.invitations.length > 0}
			<Separator />
			<section class="flex flex-col gap-4" aria-labelledby="{titleId}-pending">
				<h3 id="{titleId}-pending" class="flex gap-2 font-medium">
					<T keyName="settings.organization.invitations.title" />
					<span class="font-normal text-muted-foreground">{detail.invitations.length}</span>
				</h3>
				<ul class="flex flex-col divide-y">
					{#each detail.invitations as invitation (invitation.id)}
						{@const action = invitationAction(detail, invitation, now)}
						<li
							class="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-4"
						>
							<div class="min-w-0 sm:flex-1">
								<p class="truncate font-medium">{invitation.email}</p>
								<p class="truncate text-muted-foreground">{invitedLine(invitation)}</p>
							</div>
							<div class="flex items-center gap-2 sm:gap-4">
								<span class="flex-1 text-muted-foreground sm:flex-none">{expiry(invitation)}</span>
								<div class="flex items-center gap-1">
									<Button
										variant="ghost"
										size="sm"
										disabled={busy === invitation.id}
										aria-label={$t('settings.organization.invitations.revoke_label', {
											email: invitation.email
										})}
										onclick={() => revoke(invitation)}
									>
										<T keyName="settings.organization.invitations.revoke" />
									</Button>
									{#if action === 'resend'}
										<Button
											variant="outline"
											size="sm"
											disabled={busy === invitation.id}
											aria-label={$t('settings.organization.invitations.resend_label', {
												email: invitation.email
											})}
											onclick={() => resend(invitation)}
										>
											<T keyName="settings.organization.invitations.resend" />
										</Button>
									{:else if action === 'invite_again'}
										<Button
											variant="outline"
											size="sm"
											disabled={busy === invitation.id}
											aria-label={$t('settings.organization.invitations.invite_again_label', {
												email: invitation.email
											})}
											onclick={() => resend(invitation)}
										>
											<T keyName="settings.organization.invitations.invite_again" />
										</Button>
									{/if}
								</div>
							</div>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	</Card.Content>
</Card.Root>
