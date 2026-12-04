<script lang="ts">
	import * as Select from '@repo/ui/src/components/ui/select/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import XIcon from '@lucide/svelte/icons/x';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { T, getTranslate } from '@tolgee/svelte';

	const { t } = getTranslate();

	type Props = {
		typeFilter: 'all' | 'admin' | 'custom';
		onFilterChange: (filter: 'all' | 'admin' | 'custom') => void;
	};

	let { typeFilter, onFilterChange }: Props = $props();

	// Check if filter is active
	const hasActiveFilter = $derived(typeFilter !== 'all');

	function handleTypeChange(value: string) {
		haptic.trigger('light');
		onFilterChange(value as 'all' | 'admin' | 'custom');
	}

	function clearFilter() {
		onFilterChange('all');
	}

	type TypeOption = { value: 'all' | 'admin' | 'custom'; label: string };
	const typeOptions: TypeOption[] = $derived([
		{ value: 'all', label: $t('admin.settings.filter.all_types') },
		{ value: 'admin', label: $t('admin.settings.filter.admin_only') },
		{ value: 'custom', label: $t('admin.settings.filter.custom_only') }
	]);
</script>

<div class="flex items-center gap-2">
	<!-- Type Filter -->
	<Select.Root type="single" value={typeFilter} onValueChange={handleTypeChange}>
		<div class="w-32.5">
			<Select.Trigger
				class="w-full"
				data-testid="admin-settings-type-filter-trigger"
				aria-label={$t('admin.settings.column_type')}
			>
				{typeOptions.find((opt) => opt.value === typeFilter)?.label ??
					$t('admin.settings.filter.all_types')}
			</Select.Trigger>
		</div>
		<Select.Content>
			{#each typeOptions as option (option.value)}
				<Select.Item value={option.value} data-testid="admin-settings-type-filter-{option.value}"
					>{option.label}</Select.Item
				>
			{/each}
		</Select.Content>
	</Select.Root>

	<!-- Clear Filter Button -->
	{#if hasActiveFilter}
		<Button
			variant="ghost"
			size="filter"
			onclick={clearFilter}
			data-testid="admin-settings-filter-clear"
		>
			<XIcon class="mr-1 size-4" />
			<T keyName="admin.settings.filter.clear" />
		</Button>
	{/if}
</div>
