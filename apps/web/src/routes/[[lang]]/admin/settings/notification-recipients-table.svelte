<script lang="ts">
	import type * as v from 'valibot';
	import { SvelteMap } from 'svelte/reactivity';
	import { getTranslate } from '@tolgee/svelte';
	import { useConvexClient } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import {
		setTogglePreferenceContext,
		setPreferenceForManyContext,
		setRemoveEmailContext,
		setRowSelectionContext,
		setRecipientsContext,
		type ToggleField
	} from './recipients-context';
	import { createSvelteTable } from '@repo/ui/src/components/ui/data-table/index.ts';
	import { createRowSelection } from '@repo/ui/src/components/ui/data-table/row-selection.svelte.ts';
	import ConvexCursorTableShell from '#lib/components/tables/convex-cursor-table-shell.svelte';
	import DataTableView from '#lib/components/tables/data-table-view.svelte';
	import { createConvexCursorTable } from '#lib/tables/convex/create-convex-cursor-table.svelte.ts';
	import { createCountPrediction } from '#lib/tables/convex/count-prediction.svelte.ts';
	import { createCursorSorting } from '#lib/tables/convex/sorting.svelte.ts';
	import { createTableUrlSchema } from '#lib/tables/convex/url.js';
	import { toCursorListResult } from '#lib/tables/convex/contract.js';
	import { columns } from './columns.js';
	import type { NotificationRecipient } from '@repo/backend/confect/admin/notificationPreferences/queries.ts';
	import { adminCache } from '#lib/hooks/admin-cache.svelte.ts';
	import AddEmailDialog from './add-email-dialog.svelte';
	import { browser } from '$app/env';
	import DataTableFilters from './data-table-filters.svelte';

	const { t } = getTranslate();
	const client = useConvexClient();

	type RecipientTypeFilter = 'all' | 'admin' | 'custom';
	type RecipientSortField = 'email' | 'name' | 'type';

	const SORT_COLUMN_TO_FIELD = {
		email: 'email',
		name: 'name',
		type: 'type'
	} as const;

	const PAGE_SIZES = [1, 10, 20, 30, 50];
	const DEFAULT_PAGE_SIZE = 10;

	const recipientsTableParamsSchema = createTableUrlSchema({
		filters: { type: ['all', 'admin', 'custom'] },
		pageSizes: PAGE_SIZES,
		defaultPageSize: DEFAULT_PAGE_SIZE
	});

	function filterArgs(filters: Record<'type', string>) {
		return {
			typeFilter:
				filters.type === 'all' ? undefined : (filters.type as Exclude<RecipientTypeFilter, 'all'>)
		};
	}

	const recipientsTable = createConvexCursorTable<
		NotificationRecipient,
		'type',
		RecipientSortField,
		typeof api.admin.notificationPreferences.queries.listNotificationRecipients,
		typeof api.admin.notificationPreferences.queries.getNotificationRecipientCount,
		v.InferOutput<typeof recipientsTableParamsSchema>
	>({
		listQuery: api.admin.notificationPreferences.queries.listNotificationRecipients,
		countQuery: api.admin.notificationPreferences.queries.getNotificationRecipientCount,
		urlSchema: recipientsTableParamsSchema,
		defaultFilters: { type: 'all' },
		pageSizes: PAGE_SIZES,
		defaultPageSize: DEFAULT_PAGE_SIZE,
		sortFields: ['email', 'name', 'type'],
		buildListArgs: ({ cursor, pageSize, search, filters, sortBy }) => ({
			cursor: cursor ?? undefined,
			numItems: pageSize,
			search,
			...filterArgs(filters),
			sortBy: sortBy
				? {
						field: sortBy.field,
						direction: sortBy.direction
					}
				: undefined
		}),
		buildCountArgs: ({ search, filters }) => ({ search, ...filterArgs(filters) }),
		resolveLastPage: async ({ pageSize, search, filters }) => {
			const result = await client.query(
				api.admin.notificationPreferences.queries.resolveNotificationRecipientsLastPage,
				{
					numItems: pageSize,
					search,
					...filterArgs(filters)
				}
			);

			return {
				page: result.page,
				cursor: result.cursor
			};
		},
		toListResult: toCursorListResult,
		toCount: (result) => result
	});

	const tableParams = $derived(recipientsTable.currentUrlState);
	const pageIndex = $derived(recipientsTable.pageIndex);
	const pageSize = $derived(recipientsTable.pageSize);
	const isLoading = $derived(recipientsTable.isLoading);
	const loadError = $derived(recipientsTable.error);
	const typeFilter = $derived(recipientsTable.filters.type as RecipientTypeFilter);
	const cursorSorting = createCursorSorting({
		table: recipientsTable,
		columnToField: SORT_COLUMN_TO_FIELD
	});

	type Update = { email: string; field: ToggleField; value: boolean };

	// Track pending updates for optimistic UI
	const pendingUpdates = new SvelteMap<string, Update>();
	const confirmedUpdates = new SvelteMap<string, Update & { updatedAt: number }>();

	// Row selection state
	const rowSelection = createRowSelection(() =>
		recipientsTable.rows.map((recipient) => recipient.email)
	);

	// Add email dialog state
	let addEmailDialogOpen = $state(false);

	// Derive recipients with optimistic updates applied
	const recipientsWithUpdates: NotificationRecipient[] = $derived.by(() =>
		recipientsTable.rows.map((recipient) => {
			let shown = recipient;
			for (const { email, field, value, updatedAt } of confirmedUpdates.values()) {
				if (email === recipient.email && recipient.updatedAt < updatedAt) {
					shown = { ...shown, [field]: value };
				}
			}
			for (const { email, field, value } of pendingUpdates.values()) {
				if (email === recipient.email) shown = { ...shown, [field]: value };
			}
			return shown;
		})
	);

	const countPrediction = createCountPrediction({
		table: recipientsTable,
		cache: adminCache.recipientCount
	});

	function setPending(email: string, field: ToggleField, value: boolean) {
		const key = `${field}:${email}`;
		const update = { email, field, value };
		pendingUpdates.set(key, update);
		return () => {
			if (pendingUpdates.get(key) === update) pendingUpdates.delete(key);
		};
	}

	async function update(
		emails: string[],
		field: ToggleField,
		value: boolean,
		write: () => Promise<number>
	) {
		const settles = emails.map((email) => setPending(email, field, value));
		try {
			const updatedAt = await write();
			for (const email of emails) {
				confirmedUpdates.set(`${field}:${email}`, { email, field, value, updatedAt });
			}
		} finally {
			for (const settle of settles) settle();
		}
	}

	function togglePreference(email: string, field: ToggleField, currentValue: boolean) {
		const value = !currentValue;
		return update([email], field, value, () =>
			client.mutation(api.admin.notificationPreferences.mutations.updatePreference, {
				email,
				field,
				value
			})
		);
	}

	function setPreferenceForMany(emails: string[], field: ToggleField, value: boolean) {
		return update(emails, field, value, () =>
			client.mutation(api.admin.notificationPreferences.mutations.updatePreferences, {
				emails,
				field,
				value
			})
		);
	}

	async function removeEmail(email: string) {
		await client.mutation(api.admin.notificationPreferences.mutations.removeCustomEmail, {
			email
		});
	}

	function handleFilterChange(filter: RecipientTypeFilter) {
		recipientsTable.setFilter('type', filter);
	}

	// Provide context for cell components
	setTogglePreferenceContext(togglePreference);
	setPreferenceForManyContext(setPreferenceForMany);
	setRemoveEmailContext(removeEmail);
	setRowSelectionContext(() => rowSelection.state);
	setRecipientsContext(() => recipientsWithUpdates);

	const table = createSvelteTable({
		get data() {
			return recipientsWithUpdates;
		},
		columns,
		state: {
			get pagination() {
				return { pageIndex, pageSize };
			},
			get sorting() {
				return cursorSorting.sorting;
			},
			get rowSelection() {
				return rowSelection.state;
			}
		},
		manualPagination: true,
		manualFiltering: true,
		manualSorting: true,
		get pageCount() {
			return recipientsTable.pageCount;
		},
		getRowId: (row) => row.email,
		onSortingChange: cursorSorting.onSortingChange,
		onRowSelectionChange: rowSelection.onChange
	});
</script>

{#if browser}<ConvexCursorTableShell
		testIdPrefix="admin-settings"
		tableTestId="recipients-table"
		searchValue={tableParams.search}
		searchPlaceholder={$t('admin.settings.recipients_search_placeholder')}
		onSearchChange={recipientsTable.setSearch}
		pageIndex={recipientsTable.pageIndex}
		pageCount={recipientsTable.pageCount}
		pageSize={recipientsTable.pageSize}
		pageSizeOptions={recipientsTable.pageSizes}
		canPreviousPage={recipientsTable.canPreviousPage}
		canNextPage={recipientsTable.canNextPage}
		onFirstPage={recipientsTable.goFirst}
		onPreviousPage={recipientsTable.goPrevious}
		onNextPage={recipientsTable.goNext}
		onLastPage={recipientsTable.goLast}
		onPageSizeChange={recipientsTable.setPageSize}
		selectionText={$t('admin.settings.selected', {
			selected: rowSelection.count,
			total: countPrediction.total
		})}
	>
		{#snippet toolbarFilters()}
			<DataTableFilters {typeFilter} onFilterChange={handleFilterChange} />
		{/snippet}

		{#snippet toolbarActions()}
			<AddEmailDialog bind:open={addEmailDialogOpen} />
		{/snippet}

		{#snippet tableContent()}
			<DataTableView
				{table}
				loading={isLoading}
				error={loadError}
				skeletonRows={countPrediction.skeletonRows}
				emptyText={$t('admin.settings.no_recipients')}
				loadingText={$t('aria.loading')}
				testIdPrefix="recipients"
				rowTestId={(row) => `recipient-row-${row.id}`}
			/>
		{/snippet}
	</ConvexCursorTableShell>{/if}
