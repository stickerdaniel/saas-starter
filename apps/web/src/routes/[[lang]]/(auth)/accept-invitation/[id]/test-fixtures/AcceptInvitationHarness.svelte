<script lang="ts">
	import { TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import { FormatIcu } from '@tolgee/format-icu';
	import en from '@repo/product-config/src/i18n/en.json';
	import type { ComponentProps } from 'svelte';
	import AcceptInvitationPage from '../+page.svelte';

	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
	const data = { invitationId: 'inv_1' } as ComponentProps<typeof AcceptInvitationPage>['data'];
</script>

<TolgeeProvider {tolgee}>
	<AcceptInvitationPage {data} />
</TolgeeProvider>
