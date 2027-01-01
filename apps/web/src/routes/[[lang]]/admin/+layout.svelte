<script lang="ts">
	import SupportTicketMigrationBootstrap from '#lib/components/customer-support/support-ticket-migration-bootstrap.svelte';
	import {
		AuthenticatedLayout,
		getAdminSidebarConfig
	} from '#lib/components/authenticated/index.js';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { localizedHref } from '#lib/utils/i18n.js';
	import type { LayoutData } from './$types';
	import type { Snippet } from 'svelte';
	import { setAdminViewerId } from './viewer-context';
	import { useQuery } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';

	interface Props {
		children?: Snippet;
		data: LayoutData;
	}

	let { children, data }: Props = $props();

	// Cast viewer to include role field from BetterAuth admin plugin
	const viewer = $derived(data.viewer as typeof data.viewer & { role?: string });

	// Get count of threads awaiting admin response (for sidebar badge)
	const awaitingCount = useQuery(api.admin.support.queries.getAwaitingResponseCount, {});

	// Generate sidebar config based on current page state
	const sidebarConfig = $derived(
		getAdminSidebarConfig({
			pathname: page.url.pathname,
			lang: page.params.lang,
			supportBadge: awaitingCount.data
		})
	);

	// Full control mode for pages that manage their own scroll/padding (e.g., support with PaneForge)
	const fullControl = $derived(!page.error && page.url.pathname.includes('/admin/support'));

	// Provide current user ID for child components (e.g., preventing self-modification in admin actions)
	// Context value is intentionally snapshot for layout lifetime.
	// svelte-ignore state_referenced_locally
	setAdminViewerId(viewer?._id);

	// Keyboard shortcuts for admin sidebar navigation (⌃⇧1-5, ⌘.)
	function handleKeydown(e: KeyboardEvent) {
		const target = e.target as HTMLElement;
		if (target.closest('input, textarea, [contenteditable]')) return;

		let url: string | undefined;

		// Ctrl+Shift+number for sidebar nav (avoids macOS ⌘⇧3/4 screenshot conflict)
		if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
			const shiftRoutes: Record<string, string> = {
				Digit1: localizedHref('/admin/dashboard'),
				Digit2: localizedHref('/admin/users'),
				Digit3: localizedHref('/admin/support'),
				Digit4: localizedHref('/admin/settings'),
				Digit5: localizedHref('/admin/audit-log')
			};
			url = shiftRoutes[e.code];
		} else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === '.') {
			url = localizedHref('/app');
		}

		if (!url) return;

		e.preventDefault();
		goto(resolve(url));
	}
</script>

<svelte:document onkeydown={handleKeydown} />

<SupportTicketMigrationBootstrap />

<AuthenticatedLayout
	{sidebarConfig}
	{fullControl}
	user={viewer
		? {
				name: viewer.name ?? 'Admin',
				email: viewer.email ?? '',
				image: viewer.image ?? undefined,
				role: viewer.role ?? 'admin'
			}
		: undefined}
	routePrefix="admin"
	rootLabel="Admin"
	sidebarOpen={data.sidebarOpen}
>
	<!-- Admin pages show emails, IDs and support threads that staff copy. -->
	<div class="contents selectable">
		{@render children?.()}
	</div>
</AuthenticatedLayout>
