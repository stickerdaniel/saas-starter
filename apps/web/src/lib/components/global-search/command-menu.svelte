<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { computeCommandScore } from 'bits-ui';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Command from '@repo/ui/src/components/ui/command/index.ts';
	import * as Dialog from '@repo/ui/src/components/ui/dialog/index.ts';
	import * as Kbd from '@repo/ui/src/components/ui/kbd/index.ts';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { watch } from 'runed';
	import { getTranslate } from '@tolgee/svelte';
	import { useQuery } from 'convex-svelte';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
	import { docsPublished } from '#lib/docs/publication.js';
	import { searchDocs, type DocsSearchPage, type DocsSearchResult } from '#lib/docs/search.js';
	import { DOCS_SEARCH_INDEX_PATH, docsPath } from '#lib/docs/urls.js';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import CornerDownLeftIcon from '@lucide/svelte/icons/corner-down-left';
	import { useBillingPortal } from '#lib/components/billing/billing-portal.svelte.ts';
	import CommandMenuItem from './command-menu-item.svelte';
	import {
		SEARCH_ROUTES,
		titleizeRouteFromHref,
		type SearchRouteEntry,
		type SearchRouteGroup
	} from './search-routes';
	import { matchesSettings, settingsTabs, type SettingsSearchId } from './settings-search';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { useGlobalSearchContext } from './context.svelte.ts';

	type MenuRouteItem = SearchRouteEntry & {
		id: string;
		label: string;
		localizedUrl: string;
		value: string;
		keywords: string[];
	};

	type MenuGroup = {
		group: SearchRouteGroup;
		heading: string;
		items: MenuRouteItem[];
	};

	type SettingsItem = { id: SettingsSearchId; label: string; open: () => void };

	type EffectiveAuthState = {
		isAuthenticated: boolean;
		role: string | null;
	};

	const { t } = getTranslate();

	const globalSearch = useGlobalSearchContext();
	const auth = useAuth();
	const viewer = useQuery(api.users.viewer, () => (auth.isAuthenticated ? {} : 'skip'));

	let lastStableAuth = $state<EffectiveAuthState>({
		isAuthenticated: auth.isAuthenticated,
		role: auth.isAuthenticated ? (viewer.data?.role ?? null) : null
	});

	// Only update stable auth snapshot when auth finishes loading
	watch(
		() => ({
			isLoading: auth.isLoading,
			isAuthenticated: auth.isAuthenticated,
			role: viewer.data?.role ?? null
		}),
		({ isLoading, isAuthenticated, role }) => {
			if (isLoading) return;

			lastStableAuth = {
				isAuthenticated,
				role: isAuthenticated ? role : null
			};
		}
	);

	const effectiveAuth = $derived.by<EffectiveAuthState>(() => {
		if (auth.isLoading) return lastStableAuth;

		return {
			isAuthenticated: auth.isAuthenticated,
			role: auth.isAuthenticated ? (viewer.data?.role ?? null) : null
		};
	});

	const groupOrder: SearchRouteGroup[] = ['public', 'authentication', 'app', 'admin'];
	const groupKeyMap: Record<SearchRouteGroup, string> = {
		public: 'search.command.groups.public',
		authentication: 'search.command.groups.authentication',
		app: 'search.command.groups.app',
		admin: 'search.command.groups.admin'
	};

	function hasAccess(access: SearchRouteEntry['access']): boolean {
		if (access === 'public') return true;
		if (access === 'authenticated') return effectiveAuth.isAuthenticated;
		return effectiveAuth.isAuthenticated && effectiveAuth.role?.toLowerCase() === 'admin';
	}

	function isVisibleRoute(route: SearchRouteEntry): boolean {
		if (route.group === 'authentication' && effectiveAuth.isAuthenticated) return false;
		return hasAccess(route.access);
	}

	function getTranslatedIfExists(key: string): string | null {
		const translated = $t(key);
		if (!translated || translated === key) return null;
		return translated;
	}

	function getRouteLabel(route: SearchRouteEntry): string {
		if (route.titleKey) {
			const title = getTranslatedIfExists(route.titleKey);
			if (title) return title;
		}

		return titleizeRouteFromHref(route.href);
	}

	let search = $state('');

	const routeGroups = $derived.by(() => {
		const visibleRoutes = SEARCH_ROUTES.filter(isVisibleRoute);
		const menuGroups: MenuGroup[] = [];

		for (const group of groupOrder) {
			const heading = $t(groupKeyMap[group]);
			const items = visibleRoutes
				.filter((route) => route.group === group)
				.map((route) => {
					const label = getRouteLabel(route);
					const localizedUrl = localizedHref(route.href);
					const segmentKeywords = route.href.split('/').filter(Boolean);
					const keywords = [...new Set([...(route.keywords ?? []), ...segmentKeywords])];

					return {
						...route,
						id: `${group}:${route.href}`,
						label,
						localizedUrl,
						value: `${heading} ${label} ${route.href}`,
						keywords
					};
				});

			if (items.length > 0) {
				menuGroups.push({
					group,
					heading,
					items
				});
			}
		}

		return menuGroups;
	});

	function routeScore(heading: string, item: MenuRouteItem, terms: string[]): number {
		const phrases = [heading, item.label, item.href, ...item.keywords];
		const scores = terms.map((term) =>
			Math.max(...phrases.map((phrase) => computeCommandScore(phrase, term)))
		);
		return Math.min(...scores);
	}

	const routeResults = $derived.by(() => {
		const terms = search.split(/\s+/).filter(Boolean);
		if (terms.length === 0) return routeGroups;
		const ranked = routeGroups.flatMap((group) => {
			const items = group.items
				.map((item) => ({ item, score: routeScore(group.heading, item, terms) }))
				.filter(({ score }) => score > 0)
				.sort((a, b) => b.score - a.score);
			const best = items[0];
			return best
				? [{ score: best.score, group: { ...group, items: items.map(({ item }) => item) } }]
				: [];
		});
		return ranked.sort((a, b) => b.score - a.score).map(({ group }) => group);
	});

	const billingPortal = useBillingPortal();
	const settingsResults = $derived.by(() => {
		if (!effectiveAuth.isAuthenticated) return [];
		const entries: SettingsItem[] = settingsTabs().map((tab) => ({
			id: tab,
			label: $t(`settings.tabs.${tab}`),
			open: () => void goto(resolve(localizedHref(`/app/settings?tab=${tab}`)))
		}));
		if (billingPortal.isUsable) {
			entries.push({
				id: 'billing',
				label: $t('app.user_menu.billing'),
				open: () => void billingPortal.open()
			});
		}
		return entries.filter(({ id, label }) => matchesSettings(id, label, search));
	});

	let docsIndex = $state.raw<DocsSearchPage[] | null>(null);
	let docsRequested = false;

	$effect(() => {
		if (!docsPublished || !globalSearch.open || docsRequested) return;
		docsRequested = true;
		fetch(DOCS_SEARCH_INDEX_PATH)
			.then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
			.then((index: DocsSearchPage[]) => (docsIndex = index))
			.catch(() => (docsRequested = false));
	});

	const docsResults = $derived<DocsSearchResult[]>(
		docsIndex === null
			? []
			: search.trim()
				? searchDocs(docsIndex, search)
				: docsIndex.map((entry) => ({ slug: entry.slug, title: entry.title, section: null }))
	);

	function docsResultHref(result: DocsSearchResult): string {
		const path = docsPath(page.params.lang ?? DEFAULT_LANGUAGE, result.slug);
		return result.section ? `${path}#${result.section.id}` : path;
	}

	const isEmpty = $derived(settingsResults.length + docsResults.length + routeResults.length === 0);

	function runCommand(command: () => unknown): void {
		haptic.trigger('light');
		globalSearch.closeMenu();
		command();
	}
</script>

<Dialog.Root open={globalSearch.open} onOpenChange={globalSearch.setOpen}>
	<Dialog.Content
		showCloseButton={false}
		class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl border-none bg-popover bg-clip-padding p-2 pb-11 shadow-2xl ring-4 ring-foreground/5 dark:ring-foreground/10"
	>
		<Dialog.Header class="sr-only">
			<Dialog.Title>{$t('search.command.dialog_title')}</Dialog.Title>
			<Dialog.Description>{$t('search.command.dialog_description')}</Dialog.Description>
		</Dialog.Header>
		<Command.Root
			label={$t('search.command.dialog_title')}
			shouldFilter={false}
			class="h-auto min-h-0 flex-1 rounded-none bg-transparent"
		>
			<Command.Input placeholder={$t('search.command.input_placeholder')} bind:value={search} />
			<Command.List
				tabindex={-1}
				aria-label={$t('search.command.results_label')}
				class="h-80 max-h-none min-h-0 scroll-pt-2 scroll-pb-1.5"
			>
				{#if isEmpty}
					<Command.Empty forceMount class="py-12 text-center text-sm text-muted-foreground">
						{$t('search.command.no_results')}
					</Command.Empty>
				{/if}
				{#if settingsResults.length > 0}
					<Command.Group
						heading={$t('settings.title')}
						class="!p-0 [&_[data-command-group-heading]]:scroll-mt-16 [&_[data-command-group-heading]]:!p-3 [&_[data-command-group-heading]]:!pb-1"
					>
						{#each settingsResults as result (result.id)}
							<CommandMenuItem
								value="settings:{result.id}"
								onSelect={() => {
									runCommand(result.open);
								}}
							>
								<ArrowRightIcon />
								{result.label}
							</CommandMenuItem>
						{/each}
					</Command.Group>
				{/if}
				{#if docsResults.length > 0}
					<Command.Group
						heading={$t('docs.label')}
						class="!p-0 [&_[data-command-group-heading]]:scroll-mt-16 [&_[data-command-group-heading]]:!p-3 [&_[data-command-group-heading]]:!pb-1"
					>
						{#each docsResults as result (result.slug)}
							<CommandMenuItem
								value="docs:{result.slug}"
								onSelect={() => {
									runCommand(() => {
										void goto(resolve(docsResultHref(result)));
									});
								}}
							>
								<ArrowRightIcon />
								<span class="truncate">{result.title}</span>
								{#if result.section}
									<span class="truncate text-muted-foreground">{result.section.heading}</span>
								{/if}
							</CommandMenuItem>
						{/each}
					</Command.Group>
				{/if}
				{#each routeResults as group (group.group)}
					<Command.Group
						heading={group.heading}
						class="!p-0 [&_[data-command-group-heading]]:scroll-mt-16 [&_[data-command-group-heading]]:!p-3 [&_[data-command-group-heading]]:!pb-1"
					>
						{#each group.items as item (item.id)}
							<CommandMenuItem
								value={item.value}
								onSelect={() => {
									runCommand(() => {
										void goto(resolve(item.localizedUrl));
									});
								}}
							>
								<ArrowRightIcon />
								{item.label}
							</CommandMenuItem>
						{/each}
					</Command.Group>
				{/each}
			</Command.List>
		</Command.Root>
		<div
			class="absolute inset-x-0 bottom-0 z-20 flex h-10 items-center gap-2 rounded-b-xl border-t border-border bg-muted/50 px-4 text-xs font-medium text-muted-foreground"
		>
			<div class="flex items-center gap-2">
				<Kbd.Root variant="outline" class="bg-background"><CornerDownLeftIcon /></Kbd.Root>
				{$t('search.command.footer.go_to_page')}
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
