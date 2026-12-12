<script lang="ts">
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { OG_VIDEO } from '#lib/components/og-video.generated.js';
	import { getTranslate } from '@tolgee/svelte';
	import HeroFive from '#blocks/hero/hero-five.svelte';
	import IntegrationOne from '#blocks/integration/integration-one.svelte';
	import IntroOne from '#blocks/intro/intro-one.svelte';
	import LazyCustomerSupport from '#lib/components/customer-support/lazy-customer-support.svelte';

	let { data } = $props();
	const { t } = getTranslate();
</script>

<SEOHead
	title={$t('meta.home.title')}
	description={$t('meta.home.description')}
	video={OG_VIDEO}
	siteStructuredData
/>
<LazyCustomerSupport />

<HeroFive gettingStartedPath={data.gettingStartedPath} />
<IntroOne />
<IntegrationOne />
