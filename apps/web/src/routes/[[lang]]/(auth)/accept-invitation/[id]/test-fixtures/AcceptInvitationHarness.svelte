<script lang="ts">
	import { TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import { FormatIcu } from '@tolgee/format-icu';
	import en from '@repo/product-config/src/i18n/en.json';
	import AcceptInvitationPage from '../+page.svelte';

	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
</script>

<TolgeeProvider {tolgee}>
	<AcceptInvitationPage data={{ invitationId: 'inv_1' }} />
</TolgeeProvider>
