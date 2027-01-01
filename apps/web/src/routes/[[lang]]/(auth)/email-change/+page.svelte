<script lang="ts">
	import { T, getTranslate } from '@tolgee/svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import Logo from '#lib/components/icons/logo.svelte';
	import { localizedHref } from '#lib/utils/i18n.js';

	const { t } = getTranslate();

	const outcome = $derived.by(() => {
		if (page.url.searchParams.has('error')) return 'failed';
		return page.url.searchParams.get('changed') === 'true' ? 'changed' : 'approved';
	});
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
			<div class="flex flex-col gap-2">
				<h1 class="text-2xl font-bold">
					<T keyName={`auth.email_change.${outcome}.title`} />
				</h1>
				<p class="text-balance text-muted-foreground">
					<T keyName={`auth.email_change.${outcome}.description`} />
				</p>
			</div>
			<Button href={resolve(`${localizedHref('/app/settings')}?tab=email`)} class="w-full">
				<T keyName="auth.email_change.settings" />
			</Button>
		</div>
	</div>
</AuthPanel>
