<script lang="ts">
	import { FormatIcu } from '@tolgee/format-icu';
	import { TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import en from '@repo/product-config/src/i18n/en.json';
	import HeroFive from '../hero-five.svelte';

	let { gettingStartedPath }: { gettingStartedPath: string | undefined } = $props();
	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
</script>

<TolgeeProvider {tolgee}>
	<HeroFive {gettingStartedPath} />
</TolgeeProvider>
