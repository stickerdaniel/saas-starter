<script lang="ts">
	import { asset } from '$app/paths';
	// The notices file is emitted into the client output by the license plugin, so it is
	// absent from the static-file union that `AssetPath` lists.
	import type { AssetPath } from '$app/types';
	import { getTranslate } from '@tolgee/svelte';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import { Badge } from '@repo/ui/src/components/ui/badge/index.ts';
	import { buttonVariants } from '@repo/ui/src/components/ui/button/index.ts';
	import { cn } from '@repo/ui/src/utils.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { Label } from '@repo/ui/src/components/ui/label/index.ts';
	import {
		CATALOGUE_TEXT_FILE,
		filterCatalogueEntries,
		noticesText,
		type CatalogueEntry
	} from '#lib/licenses/catalogue.js';

	interface Props {
		/** Catalogue rows from the build; null in development, where no build collected them. */
		entries: CatalogueEntry[] | null;
	}

	let { entries }: Props = $props();

	const { t } = getTranslate();

	// Known component labels from the build tool; unknown ones render verbatim.
	const COMPONENT_KEYS: Record<string, string> = {
		client: 'licenses.components.client',
		'client-worker': 'licenses.components.client_worker',
		styles: 'licenses.components.styles',
		assets: 'licenses.components.assets',
		fonts: 'licenses.components.fonts'
	};

	let query = $state('');
	const results = $derived(filterCatalogueEntries(entries ?? [], query, componentLabel));
	const searching = $derived(query.trim() !== '');
	const downloadLabel = $derived(
		searching
			? $t('licenses.download_results', { count: results.length })
			: $t('licenses.text_link')
	);

	function componentLabel(component: string): string {
		const key = COMPONENT_KEYS[component];
		return key ? $t(key) : component;
	}

	// Without a search, or without JavaScript, the link serves the published file.
	function downloadResults(event: MouseEvent) {
		if (!searching) return;
		event.preventDefault();
		if (results.length === 0) return;
		const blob = new Blob([noticesText(results, query.trim())], {
			type: 'text/plain;charset=utf-8'
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = CATALOGUE_TEXT_FILE.replace(/\.txt$/, '-search.txt');
		link.click();
		setTimeout(() => URL.revokeObjectURL(url));
	}
</script>

<section class="space-y-4">
	<!-- The download button stacks under the heading in narrow containers. -->
	<div class="flex flex-col items-start gap-4 @xl:flex-row @xl:justify-between">
		<div class="flex min-w-0 flex-1 flex-col gap-1">
			<h1 class="text-2xl font-bold">{$t('licenses.title')}</h1>
			<p class="text-sm text-muted-foreground">{$t('licenses.intro')}</p>
		</div>
		{#if entries}
			<a
				href={asset(CATALOGUE_TEXT_FILE as AssetPath)}
				download={CATALOGUE_TEXT_FILE}
				aria-disabled={searching && results.length === 0 ? 'true' : undefined}
				class={cn(buttonVariants({ variant: 'outline' }), 'shrink-0 aria-disabled:opacity-50')}
				onclick={downloadResults}
			>
				<DownloadIcon aria-hidden="true" />
				{downloadLabel}
			</a>
		{/if}
	</div>
	{#if !entries}
		<p class="text-sm text-muted-foreground">{$t('licenses.unavailable')}</p>
	{:else}
		<div class="space-y-2">
			<Label for="third-party-license-search">{$t('licenses.search.label')}</Label>
			<Input
				id="third-party-license-search"
				type="search"
				autocomplete="off"
				placeholder={$t('licenses.search.placeholder')}
				bind:value={query}
			/>
		</div>
		<p role="status" class="text-sm text-muted-foreground">
			{$t('licenses.results', { count: results.length })}
		</p>
		{#if results.length > 0}
			<ul class="divide-y rounded-lg ring-1 ring-foreground/10">
				<!-- Native disclosure: rows open without JavaScript and before hydration. -->
				{#each results as entry (entry.id)}
					<li class="relative">
						<details class="group">
							<summary
								class={[
									'flex w-full cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1.5 py-3 pl-4 text-left outline-hidden focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden',
									entry.sourceUrl ? 'pr-14' : 'pr-4'
								]}
							>
								<ChevronRightIcon
									class="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
									aria-hidden="true"
								/>
								<span class="min-w-0 flex-1">
									<span class="font-medium break-words">{entry.name}</span>
									{#if entry.version}
										<span class="ml-1.5 text-xs text-muted-foreground">{entry.version}</span>
									{/if}
								</span>
								<!-- Below the name on narrow screens, right-aligned beside it from sm. -->
								<span
									class="flex basis-full flex-wrap gap-1.5 pl-7 sm:basis-auto sm:justify-end sm:pl-0"
								>
									<Badge variant="secondary">{entry.license}</Badge>
									{#each entry.components as component (component)}
										<Badge variant="outline">{componentLabel(component)}</Badge>
									{/each}
								</span>
							</summary>
							<div class="space-y-4 pr-4 pb-4 pl-11">
								<!-- Notice texts are legal texts and stay in their original English. -->
								{#each entry.notices as notice, index (index)}
									<div class="space-y-1">
										<!-- A label only tells several notice texts apart. -->
										{#if entry.notices.length > 1}
											<p lang="en" class="text-xs font-medium text-muted-foreground">
												{notice.label}
											</p>
										{/if}
										<pre
											lang="en"
											class="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs break-words whitespace-pre-wrap">{notice.text}</pre>
									</div>
								{/each}
							</div>
						</details>
						<!-- Outside the summary, so the link is not nested in the disclosure toggle. -->
						{#if entry.sourceUrl}
							<a
								href={entry.sourceUrl}
								target="_blank"
								rel="external noopener noreferrer"
								aria-label={$t('licenses.source', { name: entry.name })}
								class={cn(
									buttonVariants({ variant: 'ghost', size: 'icon-sm' }),
									'absolute top-2 right-3 text-muted-foreground'
								)}
							>
								<ExternalLinkIcon aria-hidden="true" />
							</a>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</section>
