<script lang="ts">
	import { TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import { FormatIcu } from '@tolgee/format-icu';
	import en from '@repo/product-config/src/i18n/en.json';
	import {
		type ImpersonationState,
		impersonationContext
	} from '#lib/hooks/use-impersonation.svelte.ts';
	import DevicesSettings from '../devices-settings.svelte';

	let { impersonating = false }: { impersonating?: boolean } = $props();

	impersonationContext.set({
		get isImpersonating() {
			return impersonating;
		}
	} as ImpersonationState);

	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
</script>

<TolgeeProvider {tolgee}>
	<DevicesSettings />
</TolgeeProvider>
