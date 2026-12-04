<script lang="ts">
	import type { Column } from '@tanstack/table-core';
	import type { DataTableFeatures } from '@repo/ui/src/components/ui/data-table/data-table.svelte.ts';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowsVerticalIcon from '@lucide/svelte/icons/arrow-up-down';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { T } from '@tolgee/svelte';
	import { cn } from '@repo/ui/src/utils.ts';

	type Props = {
		column?: Pick<
			Column<DataTableFeatures, any, unknown>,
			'getCanSort' | 'getIsSorted' | 'getToggleSortingHandler'
		>;
		titleKey: string;
		class?: string;
		testId?: string;
	};

	let { column, titleKey, class: className = '', testId }: Props = $props();

	const canSort = $derived(column?.getCanSort() ?? false);
	const sorted = $derived(column?.getIsSorted() ?? false);
</script>

{#if canSort && column}
	<Button
		variant="ghost"
		size="sm"
		class={cn('-ml-3', className)}
		onclick={column.getToggleSortingHandler()}
		data-testid={testId}
	>
		<span><T keyName={titleKey} /></span>
		{#if sorted === 'desc'}
			<ArrowDownIcon class="ml-2 size-4" />
		{:else if sorted === 'asc'}
			<ArrowUpIcon class="ml-2 size-4" />
		{:else}
			<ArrowsVerticalIcon class="ml-2 size-4" />
		{/if}
	</Button>
{:else}
	<div class={className}>
		<T keyName={titleKey} />
	</div>
{/if}
