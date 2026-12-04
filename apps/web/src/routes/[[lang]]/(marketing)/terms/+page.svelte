<script lang="ts">
	import LegalMarkdown from '#lib/components/legal-markdown.svelte';
	import ObfuscatedEmail from '#lib/components/obfuscated-email.svelte';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { getTranslate } from '@tolgee/svelte';
	import { termsDocument as source } from '#lib/content/terms.js';
	import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';

	const { t } = getTranslate();
</script>

<SEOHead title={$t('meta.terms.title')} description={$t('meta.terms.description')} />

<!-- Legal text is intentionally English-only, the English version is the governed version. -->
<div lang="en" class="mx-auto prose prose-sm max-w-3xl px-6 pt-40 pb-24 lg:px-12 dark:prose-invert">
	<LegalMarkdown content={source} />
	<p>
		To report any violations of these Terms of Service or to pose any questions, please contact us
		at <ObfuscatedEmail
			user={LEGAL_CONFIG.email.user}
			domain={LEGAL_CONFIG.email.domain}
			tld={LEGAL_CONFIG.email.tld}
			class="underline underline-offset-4"
		/>.
	</p>
</div>
