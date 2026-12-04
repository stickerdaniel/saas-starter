<script lang="ts">
	import { TolgeeCore, TolgeeProvider } from '@tolgee/svelte';
	import { FormatIcu } from '@tolgee/format-icu';
	import type { ColumnDef } from '@tanstack/table-core';
	import * as Tooltip from '@repo/ui/src/components/ui/tooltip/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { createSvelteTable, renderSnippet } from '@repo/ui/src/components/ui/data-table/index.ts';
	import type { DataTableFeatures } from '@repo/ui/src/components/ui/data-table/data-table.svelte.ts';
	import en from '@repo/product-config/src/i18n/en.json';
	import ConvexCursorTableShell from '../convex-cursor-table-shell.svelte';
	import DataTableView from '../data-table-view.svelte';

	// `panel` bounds the shell in a short fixed-height section; `page` uses the wrapper the
	// admin table pages render, where nothing above the table limits its height.
	let { layout = 'panel' }: { layout?: 'panel' | 'page' } = $props();

	type Item = { id: string; member: string; email: string; action: string };
	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
	const data: Item[] = Array.from({ length: 24 }, (_, index) => ({
		id: String(index + 1),
		member: `Member ${index + 1}`,
		email: `member${index + 1}@example.test`,
		action: 'Review completed'
	}));
	const columns: Array<ColumnDef<DataTableFeatures, Item>> = [
		{ accessorKey: 'member', header: 'Member', size: 240 },
		{ accessorKey: 'email', header: 'Email', size: 320 },
		{ accessorKey: 'action', header: 'Action', size: 280 },
		{
			id: 'review',
			header: () => renderSnippet(reviewHeading),
			size: 220,
			cell: ({ row }) => renderSnippet(reviewControl, row.original)
		}
	];
	let pageIndex = $state(0);
	const table = createSvelteTable({ data, columns, getRowId: (row) => row.id });
</script>

{#snippet reviewHeading()}
	<span class="block py-3">Review<br />member access</span>
{/snippet}

{#snippet reviewControl(item: Item)}
	<Button variant="outline" size="sm">Review {item.id}</Button>
{/snippet}

{#snippet tableShell()}
	<ConvexCursorTableShell
		testIdPrefix="scroll-check"
		searchValue=""
		searchPlaceholder="Search members"
		onSearchChange={() => {}}
		{pageIndex}
		pageCount={2}
		pageSize={24}
		pageSizeOptions={[24]}
		showRowsPerPage={false}
		canPreviousPage={pageIndex > 0}
		canNextPage={pageIndex === 0}
		onFirstPage={() => (pageIndex = 0)}
		onPreviousPage={() => (pageIndex = 0)}
		onNextPage={() => (pageIndex = 1)}
		onLastPage={() => {
			pageIndex = 1;
		}}
		onPageSizeChange={() => {}}
	>
		{#snippet tableContent()}
			<DataTableView
				{table}
				loading={false}
				error={undefined}
				skeletonRows={0}
				emptyText="No members"
				loadingText="Loading members"
				testIdPrefix="scroll-check"
			/>
		{/snippet}
	</ConvexCursorTableShell>
{/snippet}

<Tooltip.Provider>
	<TolgeeProvider {tolgee}>
		{#if layout === 'page'}
			<div class="flex flex-col gap-6 px-4 lg:px-6 xl:px-8 2xl:px-16">
				<div class="flex items-center justify-between">
					<h1 class="text-2xl font-bold">Table scroll contract</h1>
				</div>
				{@render tableShell()}
			</div>
		{:else}
			<main class="mx-auto max-w-3xl p-6">
				<h1 id="table-panel-title" class="mb-6 text-xl font-semibold">Table scroll contract</h1>
				<div class="page-viewport overflow-auto" data-testid="page-viewport">
					<section aria-labelledby="table-panel-title" class="table-panel flex min-w-0 flex-col">
						{@render tableShell()}
					</section>
				</div>
			</main>
		{/if}
	</TolgeeProvider>
</Tooltip.Provider>

<style>
	.page-viewport {
		height: calc(var(--spacing) * 135);
	}

	.table-panel {
		height: calc(var(--spacing) * 90);
	}
</style>
