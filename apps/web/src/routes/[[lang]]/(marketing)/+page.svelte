<script>
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { getTranslate } from '@tolgee/svelte';
	import HeroFive from '#blocks/hero/hero-five.svelte';
	import IntegrationOne from '#blocks/integration/integration-one.svelte';
	import IntroOne from '#blocks/intro/intro-one.svelte';
	import LazyCustomerSupport from '#lib/components/customer-support/lazy-customer-support.svelte';
	const { t } = getTranslate();
</script>

<SEOHead
	title={$t('meta.home.title')}
	description={$t('meta.home.description')}
	siteStructuredData
/>
<LazyCustomerSupport />

<HeroFive />
<IntroOne />
<IntegrationOne />
