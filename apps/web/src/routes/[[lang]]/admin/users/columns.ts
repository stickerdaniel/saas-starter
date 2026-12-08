import type { ColumnDef } from '@tanstack/table-core';
import type { DataTableFeatures } from '@repo/ui/src/components/ui/data-table/data-table.svelte.ts';
import { renderComponent, renderTextCell } from '@repo/ui/src/components/ui/data-table/index.ts';
import DataTableCheckbox from '#lib/components/data-table-checkbox.svelte';
import DataTableColumnHeader from '#lib/components/admin/data-table-column-header.svelte';
import DataTableActions from './data-table-actions.svelte';
import type { AdminUserData } from '@repo/backend/confect/admin/types.ts';
import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
import StatusBadge from './status-badge.svelte';
import RoleBadge from './role-badge.svelte';
import ProviderBadge from './provider-badge.svelte';
import UserAvatar from './user-avatar.svelte';

/**
 * Derive a sortable status value from user data.
 * Priority: closed (highest) > banned > unverified > verified (lowest)
 */
function getStatusSortValue(user: AdminUserData): number {
	if (typeof user.closedAt === 'number') return 3;
	if (user.banned) return 2;
	if (!user.emailVerified) return 1;
	return 0;
}

export function createColumns(lang: string): Array<ColumnDef<DataTableFeatures, AdminUserData>> {
	return [
		{
			id: 'select',
			size: 40,
			minSize: 40,
			maxSize: 40,
			header: ({ table }) =>
				renderComponent(DataTableCheckbox, {
					checked: table.getIsAllPageRowsSelected(),
					indeterminate: table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected(),
					onCheckedChange: (value: boolean) => table.toggleAllPageRowsSelected(!!value),
					'aria-label-key': 'admin.users.select_all'
				}),
			cell: ({ row }) =>
				renderComponent(DataTableCheckbox, {
					checked: row.getIsSelected(),
					onCheckedChange: (value: boolean) => row.toggleSelected(!!value),
					'aria-label-key': 'admin.users.select_row'
				}),
			enableSorting: false,
			enableHiding: false,
			meta: { skeleton: { kind: 'checkbox' } }
		},
		{
			accessorKey: 'name',
			accessorFn: (row) => row.name ?? '',
			size: 180,
			minSize: 180,
			header: ({ column }) =>
				renderComponent(DataTableColumnHeader, {
					column,
					titleKey: 'admin.users.name',
					testId: 'admin-users-sort-name'
				}),
			cell: ({ row }) =>
				renderComponent(UserAvatar, {
					name: row.original.name,
					email: row.original.email,
					image: row.original.image
				}),
			meta: { skeleton: { kind: 'avatar' } }
		},
		{
			accessorKey: 'email',
			size: 250,
			minSize: 200,
			header: ({ column }) =>
				renderComponent(DataTableColumnHeader, {
					column,
					titleKey: 'admin.users.email',
					testId: 'admin-users-sort-email'
				}),
			cell: ({ row }) => renderTextCell(row.original.email, { testId: 'admin-users-email-cell' }),
			filterFn: (row, _columnId, filterValue) => {
				const email = row.original.email.toLowerCase();
				const name = (row.original.name ?? '').toLowerCase();
				const search = (filterValue as string).toLowerCase();
				return email.includes(search) || name.includes(search);
			}
		},
		{
			accessorKey: 'role',
			size: 80,
			minSize: 80,
			header: ({ column }) =>
				renderComponent(DataTableColumnHeader, {
					column,
					titleKey: 'admin.users.role',
					testId: 'admin-users-sort-role'
				}),
			cell: ({ row }) =>
				renderComponent(RoleBadge, {
					role: row.original.role,
					testId: 'admin-users-role-badge'
				}),
			filterFn: (row, _columnId, filterValue: string) => {
				if (!filterValue || filterValue === 'all') return true;
				return row.original.role === filterValue;
			},
			enableSorting: true,
			meta: { skeleton: { kind: 'badge' } }
		},
		{
			id: 'status',
			accessorFn: (row) => getStatusSortValue(row),
			size: 100,
			minSize: 100,
			header: ({ column }) =>
				renderComponent(DataTableColumnHeader, {
					column,
					titleKey: 'admin.users.status'
				}),
			cell: ({ row }) =>
				renderComponent(StatusBadge, {
					closedAt: row.original.closedAt,
					banned: row.original.banned,
					emailVerified: row.original.emailVerified,
					testId: 'admin-users-status-badge'
				}),
			filterFn: (row, _columnId, filterValue: string) => {
				if (!filterValue || filterValue === 'all') return true;
				const user = row.original;
				if (filterValue === 'banned') return user.banned;
				if (filterValue === 'verified') return !user.banned && user.emailVerified === true;
				if (filterValue === 'unverified') return !user.banned && !user.emailVerified;
				return true;
			},
			enableSorting: false,
			meta: { skeleton: { kind: 'badge' } }
		},
		{
			accessorKey: 'providers',
			accessorFn: (row) => row.providers.join(','),
			size: 100,
			minSize: 80,
			header: ({ column }) =>
				renderComponent(DataTableColumnHeader, {
					column,
					titleKey: 'admin.users.provider',
					testId: 'admin-users-sort-provider'
				}),
			cell: ({ row }) =>
				renderComponent(ProviderBadge, {
					providers: row.original.providers,
					testId: 'admin-users-provider-badge'
				}),
			enableSorting: true,
			meta: { skeleton: { kind: 'icon' } }
		},
		{
			accessorKey: 'createdAt',
			size: 110,
			minSize: 110,
			header: ({ column }) =>
				renderComponent(DataTableColumnHeader, {
					column,
					titleKey: 'admin.users.created',
					testId: 'admin-users-sort-created'
				}),
			cell: ({ row }) => {
				const { createdAt } = row.original;
				return renderTextCell(
					createdAt ? new Date(createdAt).toLocaleDateString(lang || DEFAULT_LANGUAGE) : '-'
				);
			}
		},
		{
			id: 'actions',
			size: 50,
			minSize: 50,
			maxSize: 50,
			enableHiding: false,
			enableSorting: false,
			header: () =>
				renderComponent(DataTableColumnHeader, {
					titleKey: 'aria.actions',
					class: 'sr-only'
				}),
			cell: ({ row }) =>
				renderComponent(DataTableActions, { user: row.original, lang: lang || DEFAULT_LANGUAGE }),
			meta: { skeleton: { kind: 'action', size: 'icon' } }
		}
	];
}
