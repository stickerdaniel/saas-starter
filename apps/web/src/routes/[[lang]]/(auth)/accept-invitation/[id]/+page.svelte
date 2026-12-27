<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Avatar from '@repo/ui/src/components/ui/avatar/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import Logo from '#lib/components/icons/logo.svelte';
	import { authClient } from '#lib/auth-client.js';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { duringAuthChange } from '#lib/analytics/client.js';
	import { clearPersistedChatState } from '#lib/chat/core/chat-persisted-state.ts';
	import { refusalCode, refusalText } from '#lib/organizations/refusals.js';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { authPageURL } from '#lib/utils/url.js';
	import { userInitials } from '#lib/utils/user-initials.js';
	import { isRole } from '#lib/organizations/roles.js';
	import { minuteClock } from '#lib/organizations/minute-clock.svelte.ts';

	let { data } = $props();

	const { t } = getTranslate();
	const auth = useAuth();
	const client = useConvexClient();

	const invitation = useQuery(api.organizations.queries.invitation, () =>
		auth.isAuthenticated ? { invitationId: data.invitationId } : 'skip'
	);

	let pending = $state<'accept' | 'decline' | 'switch' | null>(null);

	const locale = $derived(page.data.lang ?? DEFAULT_LANGUAGE);
	const viewerEmail = $derived(page.data.viewer?.email ?? '');

	type Problem = 'not_found' | 'wrong_recipient' | 'expired' | 'closed' | 'load_failed';

	const problem = $derived.by((): Problem | null => {
		if (invitation.error) {
			const code = refusalCode(invitation.error);
			if (code === 'INVITATION_NOT_FOUND') return 'not_found';
			if (code === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION') return 'wrong_recipient';
			return 'load_failed';
		}
		if (!invitation.data) return null;
		if (invitation.data.status !== 'pending') return 'closed';
		return invitation.data.expiresAt <= minuteClock.now ? 'expired' : null;
	});

	const expiresOn = (expiresAt: number) =>
		new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(expiresAt);

	function invitedLine(inviter: string | null, role: string | null) {
		if (inviter && isRole(role))
			return $t(`auth.accept_invitation.invited_by.${role}`, { inviter });
		if (isRole(role)) return $t(`auth.accept_invitation.invited_as.${role}`);
		if (inviter) return $t('auth.accept_invitation.invited_by_only', { inviter });
		return '';
	}

	async function accept(organizationName: string) {
		pending = 'accept';
		try {
			await client.mutation(api.organizations.mutations.acceptInvitation, {
				invitationId: data.invitationId
			});
			toast.success($t('auth.accept_invitation.joined', { organization: organizationName }));
			await goto(resolve(`${localizedHref('/app/settings')}?tab=organization`));
		} catch (error) {
			toast.error(refusalText($t, error));
		} finally {
			pending = null;
		}
	}

	async function decline() {
		pending = 'decline';
		try {
			await client.mutation(api.organizations.mutations.rejectInvitation, {
				invitationId: data.invitationId
			});
			toast.success($t('auth.accept_invitation.declined'));
			await goto(resolve(localizedHref('/app')));
		} catch (error) {
			toast.error(refusalText($t, error));
		} finally {
			pending = null;
		}
	}

	async function switchAccount() {
		pending = 'switch';
		const result = await duringAuthChange(
			(fetchOptions) => authClient.signOut({ fetchOptions }),
			(result) => !result.error
		);
		if (result.error) {
			toast.error($t('common.error'));
			pending = null;
			return;
		}
		clearPersistedChatState();
		await goto(resolve(authPageURL(localizedHref('/signin'), page.url.pathname)));
		pending = null;
	}
</script>

<SEOHead
	title={$t('meta.auth.accept_invitation.title')}
	description={$t('meta.auth.accept_invitation.description')}
	noindex
/>

{#snippet switchLink()}
	<Button variant="link" disabled={pending !== null} onclick={switchAccount}>
		<T keyName="auth.accept_invitation.switch_account" />
	</Button>
{/snippet}

{#snippet note()}
	{#if invitation.data && !problem}
		<span class="block">
			{$t('auth.accept_invitation.note', {
				email: viewerEmail,
				date: expiresOn(invitation.data.expiresAt)
			})}
		</span>
	{/if}
	{@render switchLink()}
{/snippet}

<AuthPanel
	footer={problem === 'wrong_recipient' || (!problem && invitation.data) ? note : undefined}
>
	<div class="min-h-96">
		<div class="flex flex-col gap-6 p-6 md:p-8">
			<Logo class="block size-6" />
			{#if problem}
				<div class="flex flex-col gap-2">
					<h1 class="text-2xl font-bold">
						<T keyName={`auth.accept_invitation.${problem}.title`} />
					</h1>
					<p class="text-balance text-muted-foreground">
						<T keyName={`auth.accept_invitation.${problem}.description`} />
					</p>
				</div>
				<Button href={resolve(localizedHref('/app'))} class="w-full">
					<T keyName="auth.accept_invitation.dashboard" />
				</Button>
			{:else if invitation.data}
				{@const current = invitation.data}
				<div class="flex flex-col gap-2">
					<h1 class="text-2xl font-bold">
						{$t('auth.accept_invitation.title', { organization: current.organization.name })}
					</h1>
					<div class="flex items-center gap-3 text-muted-foreground">
						<Avatar.Root>
							<Avatar.Fallback>{userInitials(current.inviterName, null, 2)}</Avatar.Fallback>
						</Avatar.Root>
						<p>{invitedLine(current.inviterName, current.role)}</p>
					</div>
					{#if isRole(current.role)}
						<p class="text-balance text-muted-foreground">
							<T keyName={`auth.accept_invitation.role.${current.role}`} />
						</p>
					{/if}
				</div>
				<div class="flex flex-col gap-2">
					<Button
						class="w-full"
						disabled={pending !== null}
						onclick={() => accept(current.organization.name)}
					>
						<T keyName="auth.accept_invitation.accept" />
					</Button>
					<Button variant="outline" class="w-full" disabled={pending !== null} onclick={decline}>
						<T keyName="auth.accept_invitation.decline" />
					</Button>
				</div>
			{:else}
				<p role="status" class="text-muted-foreground">
					<T keyName="auth.accept_invitation.loading" />
				</p>
			{/if}
		</div>
	</div>
</AuthPanel>
