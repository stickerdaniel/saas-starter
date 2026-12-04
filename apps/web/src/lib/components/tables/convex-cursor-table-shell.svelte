<script lang="ts">
	import SearchIcon from '@lucide/svelte/icons/search';
	import ChevronsLeftIcon from '@lucide/svelte/icons/chevrons-left';
	import ChevronsRightIcon from '@lucide/svelte/icons/chevrons-right';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { getTranslate } from '@tolgee/svelte';
	import type { Snippet } from 'svelte';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import * as Select from '@repo/ui/src/components/ui/select/index.ts';

	const { t } = getTranslate();

	type Props = {
		testIdPrefix: string;
		searchValue: string;
		searchPlaceholder: string;
		onSearchChange: (value: string) => void;
		pageIndex: number;
		pageCount: number;
		pageSize: number;
		pageSizeOptions: readonly number[];
		canPreviousPage: boolean;
		canNextPage: boolean;
		onFirstPage: () => void;
		onPreviousPage: () => void;
		onNextPage: () => void;
		onLastPage: () => void | Promise<void>;
		onPageSizeChange: (value: number) => void;
		rowsPerPageLabel?: string;
		selectionText?: string;
		showRowsPerPage?: boolean;
		showSearch?: boolean;
		tableTestId?: string;
		searchTestId?: string;
		selectionTextTestId?: string;
		pageIndicatorTestId?: string;
		paginationPrevTestId?: string;
		paginationNextTestId?: string;
		paginationLastTestId?: string;
		toolbarFilters?: Snippet;
		toolbarActions?: Snippet;
		tableContent: Snippet;
	};

	let {
		testIdPrefix,
		searchValue,
		searchPlaceholder,
		onSearchChange,
		pageIndex,
		pageCount,
		pageSize,
		pageSizeOptions,
		canPreviousPage,
		canNextPage,
		onFirstPage,
		onPreviousPage,
		onNextPage,
		onLastPage,
		onPageSizeChange,
		rowsPerPageLabel,
		selectionText,
		showRowsPerPage = true,
		showSearch = true,
		tableTestId = `${testIdPrefix}-table`,
		searchTestId = `${testIdPrefix}-search`,
		selectionTextTestId = `${testIdPrefix}-selection-text`,
		pageIndicatorTestId = `${testIdPrefix}-page-indicator`,
		paginationPrevTestId = `${testIdPrefix}-pagination-prev`,
		paginationNextTestId = `${testIdPrefix}-pagination-next`,
		paginationLastTestId = `${testIdPrefix}-pagination-last`,
		toolbarFilters,
		toolbarActions,
		tableContent
	}: Props = $props();
</script>

<div class="flex min-h-0 min-w-0 flex-col gap-6">
	<div class="flex shrink-0 flex-wrap items-center justify-between gap-4">
		<div class="flex flex-wrap items-center gap-4">
			{#if showSearch}
				<div class="relative w-full max-w-sm sm:w-64">
					<SearchIcon
						class="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						type="search"
						placeholder={searchPlaceholder}
						adornment="leading-icon"
						data-testid={searchTestId}
						value={searchValue}
						oninput={(event) => onSearchChange((event.currentTarget as HTMLInputElement).value)}
					/>
				</div>
			{/if}

			{@render toolbarFilters?.()}
		</div>

		{@render toolbarActions?.()}
	</div>

	<div
		class="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border"
		data-testid={tableTestId}
	>
		{@render tableContent()}
	</div>

	<div class="flex shrink-0 items-center justify-between px-2">
		<div
			class="hidden flex-1 text-sm text-muted-foreground lg:flex"
			data-testid={selectionTextTestId}
		>
			{selectionText}
		</div>

		<div class="flex w-full items-center gap-8 lg:w-fit">
			{#if showRowsPerPage}
				<div class="hidden items-center gap-2 lg:flex">
					<span class="text-sm font-medium">{rowsPerPageLabel ?? $t('table.rows_per_page')}</span>
					<Select.Root
						type="single"
						value={`${pageSize}`}
						onValueChange={(value) => {
							haptic.trigger('light');
							onPageSizeChange(Number(value));
						}}
					>
						<!-- The wrapper owns the fixed width; the trigger fills it. -->
						<div class="w-20">
							<Select.Trigger
								size="sm"
								class="w-full"
								aria-label={rowsPerPageLabel ?? $t('table.rows_per_page')}
							>
								{pageSize}
							</Select.Trigger>
						</div>
						<Select.Content side="top">
							{#each pageSizeOptions as option (option)}
								<Select.Item value={`${option}`}>{option}</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>
			{/if}

			<div
				class="flex w-fit items-center justify-center text-sm font-medium"
				data-testid={pageIndicatorTestId}
			>
				{$t('table.page_indicator', { current: pageIndex + 1, total: pageCount })}
			</div>

			<div class="ml-auto flex items-center gap-2 lg:ml-0">
				<Button
					variant="outline"
					size="icon-sm"
					class="hidden lg:flex"
					onclick={() => {
						haptic.trigger('light');
						onFirstPage();
					}}
					disabled={!canPreviousPage}
				>
					<span class="sr-only">{$t('table.pagination.first')}</span>
					<ChevronsLeftIcon />
				</Button>
				<Button
					variant="outline"
					size="icon-sm"
					onclick={() => {
						haptic.trigger('light');
						onPreviousPage();
					}}
					disabled={!canPreviousPage}
					data-testid={paginationPrevTestId}
				>
					<span class="sr-only">{$t('table.pagination.previous')}</span>
					<ChevronLeftIcon />
				</Button>
				<Button
					variant="outline"
					size="icon-sm"
					onclick={() => {
						haptic.trigger('light');
						onNextPage();
					}}
					disabled={!canNextPage}
					data-testid={paginationNextTestId}
				>
					<span class="sr-only">{$t('table.pagination.next')}</span>
					<ChevronRightIcon />
				</Button>
				<Button
					variant="outline"
					size="icon-sm"
					class="hidden lg:flex"
					onclick={() => {
						haptic.trigger('light');
						void onLastPage();
					}}
					disabled={!canNextPage}
					data-testid={paginationLastTestId}
				>
					<span class="sr-only">{$t('table.pagination.last')}</span>
					<ChevronsRightIcon />
				</Button>
			</div>
		</div>
	</div>
</div>
