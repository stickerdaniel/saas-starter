<script lang="ts" module>
	export interface DocsHeaderLink {
		label: string;
		path: string;
	}
</script>

<script lang="ts">
	import { getTranslate } from '@tolgee/svelte';
	import { resolve } from '$app/paths';
	import ArrowUpRightIcon from '@lucide/svelte/icons/arrow-up-right';
	import SearchIcon from '@lucide/svelte/icons/search';
	import CommandTrigger from '#lib/components/global-search/command-trigger.svelte';
	import { useGlobalSearchContext } from '#lib/components/global-search/context.svelte.ts';
	import LanguageSwitcher from '#lib/components/LanguageSwitcher.svelte';
	import * as Breadcrumb from '@repo/ui/src/components/ui/breadcrumb/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import LightSwitch from '@repo/ui/src/components/ui/light-switch/light-switch.svelte';
	import { Separator } from '@repo/ui/src/components/ui/separator/index.ts';
	import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
	import { getRepositoryUrl } from '@repo/product-config/src/config/site.ts';
	import type { DocsNavSection } from '#lib/docs/navigation.js';
	import { docsPath } from '#lib/docs/urls.js';
	import { localizedHref } from '#lib/utils/i18n.js';
	import DocsMobileNav from './docs-mobile-nav.svelte';
	import GithubIcon from '#lib/components/icons/github-icon.svelte';
	import Logo from '#lib/components/icons/logo.svelte';

	let {
		sections,
		currentSlug,
		lang
	}: {
		sections: readonly DocsNavSection[];
		currentSlug: string;
		lang: string;
	} = $props();

	const { t } = getTranslate();
	const globalSearch = useGlobalSearchContext();
	const homePath = $derived(localizedHref('/', lang));
	const links = $derived<DocsHeaderLink[]>([{ label: $t('nav.live_demo'), path: homePath }]);
</script>

<header class="sticky top-(--top-notices-height,0px) z-50 w-full bg-background">
	<div class="flex h-(--docs-header-height) items-center gap-2 px-6">
		<DocsMobileNav {links} {sections} {currentSlug} {lang} />
		<Button
			variant="ghost"
			size="icon-sm"
			class="md:hidden"
			aria-label={$t('search.command.dialog_title')}
			onclick={globalSearch.openMenu}
			onpointerenter={globalSearch.preloadMenu}
			onfocus={globalSearch.preloadMenu}
		>
			<SearchIcon aria-hidden="true" />
		</Button>
		<div class="hidden items-center gap-1 lg:flex">
			<Breadcrumb.Root class="ms-2.75 me-2">
				<Breadcrumb.List class="flex-nowrap">
					<Breadcrumb.Item>
						<Breadcrumb.Link href={resolve(homePath)}>
							<span
								class="inline-flex items-center gap-2 text-base font-semibold tracking-tight text-foreground"
							>
								<Logo class="size-5" />
								{LEGAL_CONFIG.brandName}
							</span>
						</Breadcrumb.Link>
					</Breadcrumb.Item>
					<Breadcrumb.Separator>/</Breadcrumb.Separator>
					<Breadcrumb.Item>
						<Breadcrumb.Link
							href={resolve(docsPath(lang, ''))}
							aria-current={currentSlug === '' ? 'page' : undefined}
						>
							<span class="text-base font-medium">{$t('docs.breadcrumb')}</span>
						</Breadcrumb.Link>
					</Breadcrumb.Item>
				</Breadcrumb.List>
			</Breadcrumb.Root>
			{#each links as link (link.path)}
				<Button variant="ghost" size="sm" href={resolve(link.path)}>
					{link.label}
					<ArrowUpRightIcon aria-hidden="true" class="text-muted-foreground" />
				</Button>
			{/each}
		</div>
		<div class="ms-auto flex items-center gap-2 md:flex-1 md:justify-end">
			<div class="hidden md:flex">
				<CommandTrigger />
			</div>
			<Separator decorative orientation="vertical" class="ms-2 hidden h-4! lg:block" />
			<Button
				variant="ghost"
				size="icon-sm"
				href={getRepositoryUrl()}
				target="_blank"
				rel="noopener noreferrer"
				aria-label={$t('aria.github_repository')}
			>
				<GithubIcon />
			</Button>
			<Separator decorative orientation="vertical" class="h-4!" />
			<LightSwitch variant="ghost" />
			<LanguageSwitcher variant="ghost" />
		</div>
	</div>
</header>
