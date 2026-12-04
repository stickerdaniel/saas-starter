<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { useGlobalSearchContext } from '#lib/components/global-search/context.svelte.ts';
	import * as Empty from '@repo/ui/src/components/ui/empty/index.ts';
	import * as InputGroup from '@repo/ui/src/components/ui/input-group/index.ts';
	import * as Kbd from '@repo/ui/src/components/ui/kbd/index.ts';
	import { getLegalEmailAddress } from '@repo/product-config/src/config/legal.ts';
	import { getLanguage } from '@repo/product-config/src/i18n/languages.ts';
	import { buildBugReportMailto } from '#lib/utils/mailto.js';
	import SearchIcon from '@lucide/svelte/icons/search';
	import translationsByLang from '#lib/i18n/error-translations.generated.json';

	const currentLang = $derived(
		getLanguage(page.params.lang ?? page.url.pathname.split('/')[1]).code
	);
	const homeHref = $derived(`/${currentLang}`);
	const isNotFound = $derived(page.status === 404);
	const translations = $derived(
		translationsByLang[currentLang as keyof typeof translationsByLang] ?? translationsByLang.en
	);
	const title = $derived(
		isNotFound
			? translations.error_page.not_found_title
			: `${page.status} - ${translations.error_page.generic_title}`
	);
	const email = getLegalEmailAddress();
	const descriptionParts = $derived.by(() => {
		if (isNotFound) return null;
		const [prefix, suffix = ''] = translations.error_page.generic_description.split('{email}');
		return { prefix, suffix };
	});
	const mailtoHref = $derived(
		buildBugReportMailto({
			email,
			subjectTemplate: translations.error_page.bug_report_subject,
			bodyTemplate: translations.error_page.bug_report_body,
			url: page.url,
			status: page.status
		})
	);

	let globalSearch: ReturnType<typeof useGlobalSearchContext> | null = null;

	try {
		globalSearch = useGlobalSearchContext();
	} catch {
		globalSearch = null;
	}

	// Assign location directly so the OS mail handler opens in the current tab.
	// target="_blank" would spawn an empty about:blank tab for the mailto.
	function openMailto(event: MouseEvent): void {
		event.preventDefault();
		window.location.href = mailtoHref;
	}

	function openGlobalSearch(): void {
		globalSearch?.openMenu();
	}

	function handleSearchTriggerKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			openGlobalSearch();
		}
	}
</script>

<main
	id="main-content"
	class="grid min-h-dvh-below-notices w-full place-items-center px-4 py-8 selectable"
>
	<Empty.Root class="w-full max-w-xl bg-background/60">
		<Empty.Header>
			<Empty.Title>{title}</Empty.Title>
			<Empty.Description>
				{#if isNotFound}
					{translations.error_page.not_found_description}
				{:else if descriptionParts}
					{descriptionParts.prefix}<!-- eslint-disable-next-line svelte/no-navigation-without-resolve --><a
						href={mailtoHref}
						onclick={openMailto}
						class="hover:!text-current">{email}</a
					>{descriptionParts.suffix}
				{/if}
			</Empty.Description>
		</Empty.Header>
		<Empty.Content>
			<InputGroup.Root class="sm:w-3/4" onclick={openGlobalSearch}>
				<InputGroup.Input
					placeholder={translations.error_page.search_placeholder}
					readonly
					aria-readonly="true"
					tabindex={0}
					onkeydown={handleSearchTriggerKeydown}
				/>
				<InputGroup.Addon>
					<SearchIcon />
				</InputGroup.Addon>
				<InputGroup.Addon align="inline-end">
					<Kbd.Root variant="outline">/</Kbd.Root>
				</InputGroup.Addon>
			</InputGroup.Root>
			<Empty.Description>
				{translations.error_page.need_help}
				<a href={resolve(homeHref)} class="text-primary underline-offset-4 hover:underline">
					{translations.error_page.back_home}
				</a>
			</Empty.Description>
		</Empty.Content>
	</Empty.Root>
</main>
