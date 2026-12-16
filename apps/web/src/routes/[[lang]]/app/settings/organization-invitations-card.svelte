<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { refusalText } from '#lib/organizations/refusals.js';
	import { isRole } from '#lib/organizations/roles.js';
	import {
		expiryText,
		invitationAction,
		type OrganizationDetail,
		type OrganizationInvitation
	} from './organization-rules.ts';

	let { detail, now }: { detail: OrganizationDetail; now: number } = $props();

	const { t } = getTranslate();
	const client = useConvexClient();

	let busy = $state<string | null>(null);

	const organizationId = $derived(detail.organization.id);

	const reason = (error: unknown) => refusalText($t, error);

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
		<Card.Title><T keyName="settings.organization.invitations.title" /></Card.Title>
		<Card.Description>
			<T keyName="settings.organization.invitations.description" />
		</Card.Description>
	</Card.Header>
	<Card.Content>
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
	</Card.Content>
</Card.Root>
