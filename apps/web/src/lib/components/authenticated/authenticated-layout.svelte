<script lang="ts">
	import { browser } from '$app/env';
	import { afterNavigate } from '$app/navigation';
	import * as Sidebar from '@repo/ui/src/components/ui/sidebar/index.ts';
	import AuthenticatedSidebar from './authenticated-sidebar.svelte';
	import SidebarPasskeyOffer from '#lib/components/auth/sidebar-passkey-offer.svelte';
	import { PasskeyNudgeClaim } from '#lib/components/auth/passkey-enrollment.svelte.ts';
	import AuthenticatedHeader from './authenticated-header.svelte';
	import AuthConnectionFallback from './auth-connection-fallback.svelte';
	import { ScrollArea } from '@repo/ui/src/components/ui/scroll-area/index.ts';
	import type { Snippet } from 'svelte';
	import type { NavSubItem, ShellTour, SidebarConfig, User } from './types';

	interface Props {
		children?: Snippet;
		sidebarConfig: SidebarConfig;
		user?: User;
		routePrefix: string;
		rootLabel: string;
		fullControl?: boolean;
		/** Thread sub-items passed separately to preserve DOM nodes in autoAnimate */
		threadSubItems?: NavSubItem[];
		/** Whether more threads exist beyond the currently loaded threadSubItems */
		threadsHasMore?: boolean;
		/** Requests a bigger thread page from the owning query */
		onLoadMoreThreads?: () => void;
		onRenameThread?: (threadId: string, title: string) => Promise<unknown>;
		onDeleteThread?: (threadId: string) => Promise<unknown>;
		/** Persisted sidebar open/collapsed state, read server-side for a flash-free first paint */
		sidebarOpen?: boolean;
		tour?: ShellTour;
	}

	let {
		children,
		sidebarConfig,
		user,
		routePrefix,
		rootLabel,
		fullControl = false,
		threadSubItems,
		threadsHasMore = false,
		onLoadMoreThreads,
		onRenameThread = async () => {},
		onDeleteThread = async () => {},
		sidebarOpen,
		tour
	}: Props = $props();

	let sidebarElement = $state<HTMLElement | null>(null);

	const passkeyNudge = new PasskeyNudgeClaim(() => routePrefix === 'app');

	$effect(() => {
		if (!browser || !user) return;

		document.documentElement.classList.add('auth-shell-bg');
		document.body.classList.add('auth-shell-bg');

		return () => {
			document.documentElement.classList.remove('auth-shell-bg');
			document.body.classList.remove('auth-shell-bg');
		};
	});
</script>

{#if user}
	<!-- Sized here, not on the provider: the viewport height minus the top notices
	     is a shared utility the provider's class contract cannot name. -->
	<div class="h-svh-below-notices">
		<Sidebar.Provider
			open={sidebarOpen}
			{afterNavigate}
			holdMobileOpen={tour?.holdsMobileSheet}
			style="--sidebar-width: calc(var(--spacing) * 72); --header-height: calc(var(--spacing) * 12);"
			class="h-full overflow-hidden"
		>
			{@render tour?.bridge({ sidebarElement })}
			<AuthenticatedSidebar
				bind:ref={sidebarElement}
				mobileSheetContentProps={tour?.sheetContentProps}
				onStartTour={tour?.requestStart}
				variant="inset"
				config={sidebarConfig}
				{user}
				{threadSubItems}
				{threadsHasMore}
				{onLoadMoreThreads}
				{onRenameThread}
				{onDeleteThread}
			>
				{#snippet footerStart()}
					{#if passkeyNudge.shows}
						<SidebarPasskeyOffer nudge={passkeyNudge} />
					{/if}
				{/snippet}
			</AuthenticatedSidebar>
			<!-- Chat pages drop the inset's white so the sidebar tone carries the whole
			     surface, header included. The composer pill is bg-popover (white), which
			     on bg-background had no edge at all in light mode; against the sidebar
			     tone it reads as its own surface. Dark mode keeps the inset, where
			     sidebar and popover are the same value and only background differs. -->
			<Sidebar.Inset
				id="main-content"
				surface={fullControl ? 'sidebar' : 'default'}
				class={fullControl ? 'flex flex-col overflow-hidden' : ''}
			>
				<AuthenticatedHeader {routePrefix} {rootLabel} />

				{#if fullControl}
					<!-- Full control: page manages scroll, no padding -->
					<div class="@container/main min-h-0 flex-1">
						{@render children?.()}
					</div>
				{:else}
					<!-- Default: layout manages scroll with padding -->
					<ScrollArea class="overflow-hidden">
						<div class="flex flex-1 flex-col">
							<div class="@container/main flex flex-1 flex-col gap-2">
								<div class="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
									{@render children?.()}
								</div>
							</div>
						</div>
					</ScrollArea>
				{/if}
			</Sidebar.Inset>
		</Sidebar.Provider>
	</div>
{:else}
	<!-- No server-resolved user: render a recover/retry state instead of a blank
	     page. Happens when SSR could not authenticate (e.g. a wrong device clock
	     made the browser drop the short-lived auth cookie), where a plain reload
	     would otherwise show nothing. -->
	<AuthConnectionFallback />
{/if}
