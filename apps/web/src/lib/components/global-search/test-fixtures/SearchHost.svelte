<script lang="ts">
	import { untrack } from 'svelte';
	import { FormatSimple, TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import de from '@repo/product-config/src/i18n/de.json';
	import en from '@repo/product-config/src/i18n/en.json';
	import { setGlobalSearchContext } from '../context.svelte.ts';
	import GlobalSearchShell from '../global-search-shell.svelte';
	import CommandTrigger from '../command-trigger.svelte';

	let { language = 'en' }: { language?: string } = $props();

	const tolgee = TolgeeCore()
		.use(FormatSimple())
		.init({ language: untrack(() => language), staticData: { de, en } });
	setGlobalSearchContext();
</script>

<TolgeeProvider {tolgee}>
	<CommandTrigger />
	<label>Unrelated input <input /></label>
	<GlobalSearchShell />
</TolgeeProvider>
