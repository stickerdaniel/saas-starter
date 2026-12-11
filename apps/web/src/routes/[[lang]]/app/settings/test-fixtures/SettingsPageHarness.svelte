<script lang="ts">
	import { TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import { FormatIcu } from '@tolgee/format-icu';
	import en from '@repo/product-config/src/i18n/en.json';
	import type { ComponentProps } from 'svelte';
	import SettingsPage from '../+page.svelte';

	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
	const data = { hasPassword: true, user: null } as ComponentProps<typeof SettingsPage>['data'];
</script>

<TolgeeProvider {tolgee}>
	<SettingsPage {data} />
</TolgeeProvider>
