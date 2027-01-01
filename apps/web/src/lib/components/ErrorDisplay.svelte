<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import { useGlobalSearchContext } from '#lib/components/global-search/context.svelte.ts';
	import LearnMoreChevron from '#lib/components/motion/learn-more-chevron.svelte';
	import HeroFiveCta from '@repo/ui/src/components/ui/owned/hero-five-cta.svelte';
	import { cn } from '@repo/ui/src/utils.ts';
	import { getLegalEmailAddress } from '@repo/product-config/src/config/legal.ts';
	import { getLanguage } from '@repo/product-config/src/i18n/languages.ts';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { buildBugReportMailto } from '#lib/utils/mailto.js';
	import SearchIcon from '@lucide/svelte/icons/search';
	import translationsByLang from '#lib/i18n/error-translations.generated.json';

	let {
		home = '/',
		class: className
	}: {
		/** Where "Go to home page" leads: the start of the area the error stands in. */
		home?: '/' | '/app' | '/admin';
		class?: string;
	} = $props();

	const globalSearch = useGlobalSearchContext();

	const currentLang = $derived(
		getLanguage(page.params.lang ?? page.url.pathname.split('/')[1]).code
	);
	const homeHref = $derived(resolve(localizedHref(home, currentLang)));
	const isNotFound = $derived(page.status === 404);
	const translations = $derived(
		translationsByLang[currentLang as keyof typeof translationsByLang] ?? translationsByLang.en
	);
	const title = $derived(
		isNotFound ? translations.error_page.not_found_title : translations.error_page.generic_title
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

	// Assign location directly so the OS mail handler opens in the current tab.
	// target="_blank" would spawn an empty about:blank tab for the mailto.
	function openMailto(event: MouseEvent): void {
		event.preventDefault();
		window.location.href = mailtoHref;
	}
</script>

<SEOHead noindex {title} />

<section
	class={cn(
		'relative isolate mx-auto flex w-full max-w-6xl flex-col items-center justify-center px-6 pt-10 pb-34 text-center sm:pb-52 lg:px-12',
		className
	)}
>
	<h1 class="text-5xl text-balance md:text-6xl">{title}</h1>
	<p class="mt-6 max-w-md text-lg text-balance">
		{#if descriptionParts}
			{descriptionParts.prefix}<!-- eslint-disable-next-line svelte/no-navigation-without-resolve --><a
				href={mailtoHref}
				onclick={openMailto}
				class="underline underline-offset-4">{email}</a
			>{descriptionParts.suffix}
		{:else}
			{translations.error_page.not_found_description}
		{/if}
	</p>
	<div class="mt-8 flex flex-col items-center gap-2 sm:flex-row">
		<HeroFiveCta emphasis="primary" href={homeHref}>
			{translations.error_page.back_home}
			<LearnMoreChevron class="ml-1" />
		</HeroFiveCta>
		<HeroFiveCta emphasis="secondary" onclick={globalSearch.openMenu} class="sm:-mr-5">
			<SearchIcon aria-hidden="true" />
			{translations.error_page.search_pages}
		</HeroFiveCta>
	</div>
	<div
		aria-hidden="true"
		class="status pointer-events-none absolute inset-x-0 bottom-0 -z-10 flex justify-center overflow-hidden font-semibold tracking-tight select-none"
	>
		<span class="bg-linear-to-b from-foreground/16 to-foreground/4 bg-clip-text text-transparent">
			{page.status}
		</span>
	</div>
</section>

<style>
	.status {
		height: clamp(4.75rem, 17vw, 13rem);
		font-size: clamp(11rem, 38vw, 29rem);
		line-height: 0.76;
	}
</style>
