<script lang="ts">
	import { onMount } from 'svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type {
		EmailChangeRejection,
		EmailChangeStep
	} from '@repo/backend/confect/schemas/emailChange.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { authClient } from '#lib/auth-client.js';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import Logo from '#lib/components/icons/logo.svelte';
	import { localizedHref } from '#lib/utils/i18n.js';

	const { t } = getTranslate();

	const OUTCOMES = {
		approval: 'approved',
		confirmation: 'changed',
		INVALID_TOKEN: 'failed',
		USER_ALREADY_EXISTS: 'taken'
	} as const satisfies Record<
		EmailChangeStep | Exclude<EmailChangeRejection, 'OTHER_ACCOUNT'>,
		string
	>;
	type Outcome = (typeof OUTCOMES)[keyof typeof OUTCOMES];

	const token = $derived(page.url.searchParams.get('token'));
	const step = $derived<EmailChangeStep>(
		page.url.searchParams.get('step') === 'confirmation' ? 'confirmation' : 'approval'
	);

	let hydrated = $state(false);
	let sending = $state(false);
	let outcome = $state<Outcome | null>(null);
	let retry = $state<'other_account' | 'not_sent' | null>(null);
	const view = $derived(outcome ?? (token ? step : 'failed'));

	onMount(() => {
		hydrated = true;
	});

	async function carryOut() {
		sending = true;
		retry = null;
		try {
			const { data, error } = await authClient.$fetch<
				{ step: EmailChangeStep },
				{ code?: EmailChangeRejection }
			>('/change-email/commit', { method: 'POST', body: { token } });
			if (data) outcome = OUTCOMES[data.step];
			else if (error.code === 'INVALID_TOKEN' || error.code === 'USER_ALREADY_EXISTS')
				outcome = OUTCOMES[error.code];
			else retry = error.code === 'OTHER_ACCOUNT' ? 'other_account' : 'not_sent';
		} catch {
			retry = 'not_sent';
		} finally {
			sending = false;
		}
	}
</script>

<SEOHead
	title={$t('meta.auth.email_change.title')}
	description={$t('meta.auth.email_change.description')}
	noindex
/>

<AuthPanel>
	<div class="min-h-96">
		<div class="flex flex-col gap-6 p-6 md:p-8">
			<Logo class="block size-6" />
			<div class="flex flex-col gap-2" role="status">
				<h1 class="text-2xl font-bold">
					<T keyName={`auth.email_change.${view}.title`} />
				</h1>
				<p class="text-balance text-muted-foreground">
					<T keyName={`auth.email_change.${view}.description`} />
				</p>
			</div>
			{#if retry}
				<div
					role="alert"
					class="rounded-md bg-destructive/10 p-3 text-sm text-destructive selectable"
				>
					<T keyName={`auth.email_change.${retry}`} />
				</div>
			{/if}
			{#if view === 'approval' || view === 'confirmation'}
				<Button onclick={carryOut} disabled={!hydrated || sending} class="w-full">
					<T keyName={`auth.email_change.${view}.button`} />
				</Button>
			{:else}
				<Button href={resolve(`${localizedHref('/app/settings')}?tab=email`)} class="w-full">
					<T keyName="auth.email_change.settings" />
				</Button>
			{/if}
		</div>
	</div>
</AuthPanel>
