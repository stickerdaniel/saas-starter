<script lang="ts">
	import LegalMarkdown from '#lib/components/legal-markdown.svelte';
	import ObfuscatedEmail from '#lib/components/obfuscated-email.svelte';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { analyticsPreferencesContext } from '#lib/analytics/preferences.svelte.ts';
	import Button from '@repo/ui/src/components/ui/button/button.svelte';
	import { getTranslate } from '@tolgee/svelte';
	import { privacyDocument as source } from '#lib/content/privacy.js';
	import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';

	const { t } = getTranslate();
	const preferences = analyticsPreferencesContext.get();

	afterNavigate(({ to }) => {
		if (!to?.url.searchParams.has('preferences')) return;
		const url = new URL(to.url);
		url.searchParams.delete('preferences');
		preferences.open();
		void goto(resolve(localizedHref('/privacy') + url.search + url.hash), {
			replace: true,
			reset: false
		});
	});
</script>

<SEOHead title={$t('meta.privacy.title')} description={$t('meta.privacy.description')} />

<div class="mx-auto max-w-3xl px-6 pt-40 pb-24 lg:px-12">
	{#if preferences.state.enabled}
		<Button variant="outline" onclick={() => preferences.open()}>
			{$t('analytics.consent.privacy_settings')}
		</Button>
	{/if}
	<!-- Legal text is intentionally English-only, the English version is the governed version. -->
	<div lang="en" class="prose prose-sm max-w-none dark:prose-invert">
		<LegalMarkdown content={source} />
		<p>
			For privacy-related questions or to exercise your rights, please contact us at
			<ObfuscatedEmail
				user={LEGAL_CONFIG.email.user}
				domain={LEGAL_CONFIG.email.domain}
				tld={LEGAL_CONFIG.email.tld}
				class="underline underline-offset-4"
			/>.
		</p>
	</div>
</div>
