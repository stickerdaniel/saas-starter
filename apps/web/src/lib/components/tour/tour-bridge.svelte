<script lang="ts">
	import { Portal } from 'bits-ui';
	import { onMount, untrack } from 'svelte';
	import { fromStore } from 'svelte/store';
	import { onNavigate } from '$app/navigation';
	import { useSidebar } from '@repo/ui/src/components/ui/sidebar/index.ts';
	import { isVisitor } from '@repo/backend/confect/utils/visitor.ts';
	import { authClient } from '#lib/auth-client.js';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { analyticsPreferencesContext } from '#lib/analytics/preferences.svelte.ts';
	import { consentSignal, type AdmissionSignals } from './admission';
	import { cardWidth, placeCard, PAD, type PlacementInput } from './placement';
	import type { AppTour, TourRun } from './tour-controller.svelte.ts';
	import TourCard from './tour-card.svelte';

	let {
		tour,
		sidebarElement,
		passkey
	}: {
		tour: AppTour;
		sidebarElement: HTMLElement | null;
		passkey: AdmissionSignals['passkey'];
	} = $props();

	const ANCHOR_LOSS_MS = 2000;

	const sidebar = useSidebar();
	const auth = useAuth();
	const session = fromStore(authClient.useSession());
	const preferences = analyticsPreferencesContext.get();
	let card = $state<HTMLElement | null>(null);

	const sheet = $derived(
		sidebar.isMobile && sidebarElement?.dataset.mobile === 'true' ? sidebarElement : null
	);

	const identity = $derived.by(() => {
		const data = session.current.data;
		if (!data || isVisitor(data.user) || data.session.impersonatedBy) return null;
		return { userId: data.user.id, role: data.user.role ?? undefined };
	});

	const signals = $derived.by((): AdmissionSignals => {
		const { data, isPending } = session.current;
		const { config, state } = preferences;
		return {
			session:
				isPending || !data || auth.isLoading || !auth.isAuthenticated
					? 'pending'
					: {
							userId: data.user.id,
							role: data.user.role ?? undefined,
							impersonated: Boolean(data.session.impersonatedBy)
						},
			passkey,
			consent: consentSignal(config, state),
			sidebarCollapsed: !sidebar.isMobile && !sidebar.open
		};
	});

	const target = $derived.by(() => {
		const run = tour.run;
		if (run?.phase !== 'showing') return null;
		return run.surface === 'mobile' ? sheet : document.body;
	});

	onMount(() =>
		tour.connect({
			sidebar,
			identity: () => identity,
			sheet: () => sheet,
			card: () => card
		})
	);

	$effect(() => {
		tour.admit(() => signals);
	});

	$effect(() => {
		const userId = identity?.userId ?? null;
		untrack(() => tour.identityChanged(userId));
	});

	$effect(() => {
		const run = tour.run;
		if (!run) return;
		const lost =
			run.surface === 'mobile'
				? !sidebar.isMobile || !sidebar.openMobile
				: sidebar.isMobile || !sidebar.open;
		if (lost) untrack(() => tour.abort());
	});

	$effect(() => {
		const run = tour.run;
		const element = card;
		if (run?.phase !== 'showing' || !element) return;
		void run.index;
		return untrack(() => showStep(element, run));
	});

	onNavigate((navigation) => {
		tour.navigated(navigation.from?.url.pathname !== navigation.to?.url.pathname);
	});

	function box(element: Element | null | undefined) {
		return element ? element.getBoundingClientRect() : null;
	}

	function showStep(element: HTMLElement, run: TourRun): () => void {
		const surface =
			run.surface === 'mobile' ? sheet : document.querySelector('[data-slot="sidebar-inner"]');
		let anchor: HTMLElement | null = null;
		let lossTimer: ReturnType<typeof setTimeout> | undefined;
		let focused = false;

		const place = () => {
			const live = tour.anchor();
			if (!live) {
				lossTimer ??= setTimeout(() => tour.abort(), ANCHOR_LOSS_MS);
				return;
			}
			clearTimeout(lossTimer);
			lossTimer = undefined;
			if (live !== anchor) {
				anchor?.removeAttribute('data-tour-current');
				anchor = live;
				anchor.dataset.tourCurrent = '';
				document.documentElement.dataset.tourActive = '';
			}
			const input: PlacementInput = {
				anchor: anchor.getBoundingClientRect(),
				rail: box(document.querySelector('[data-slot="sidebar-container"]')),
				sheetWidth: run.surface === 'mobile' ? (box(sheet)?.width ?? null) : null,
				viewport: { width: window.innerWidth, height: window.innerHeight }
			};
			const width = cardWidth(input);
			element.style.setProperty('--tour-width', `${width}px`);
			element.style.setProperty('--tour-max-height', `${window.innerHeight - 2 * PAD}px`);
			const { placement, left, top, arrow } = placeCard(input, width, element.offsetHeight);
			element.style.setProperty('--tour-left', `${left}px`);
			element.style.setProperty('--tour-top', `${top}px`);
			element.style.setProperty('--tour-arrow', `${arrow - 5}px`);
			element.dataset.placement = placement;
			const placed = element.getBoundingClientRect();
			element.style.setProperty('--tour-left', `${2 * left - placed.left}px`);
			element.style.setProperty('--tour-top', `${2 * top - placed.top}px`);
			if (!focused) {
				focused = true;
				element.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
			}
		};

		place();
		const layout = new ResizeObserver(place);
		layout.observe(element);
		surface
			?.querySelectorAll('[data-sidebar="content"], [data-sidebar="footer"]')
			.forEach((part) => layout.observe(part));
		surface?.addEventListener('animationend', place);
		surface?.addEventListener('transitionend', place);
		window.addEventListener('resize', place);
		document.addEventListener('scroll', place, true);
		return () => {
			clearTimeout(lossTimer);
			layout.disconnect();
			surface?.removeEventListener('animationend', place);
			surface?.removeEventListener('transitionend', place);
			window.removeEventListener('resize', place);
			document.removeEventListener('scroll', place, true);
			anchor?.removeAttribute('data-tour-current');
		};
	}

	function onWindowKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		if (tour.run?.phase !== 'showing' || tour.run.surface !== 'desktop') return;
		event.preventDefault();
		tour.dismiss();
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if target && tour.run}
	<Portal to={target}>
		<TourCard
			bind:ref={card}
			steps={tour.run.steps}
			index={tour.run.index}
			onskip={() => tour.dismiss()}
			onback={() => tour.back()}
			onnext={() => tour.next()}
		/>
	</Portal>
{/if}

<style>
	:global(html[data-tour-active])
		:global(
			:is([data-slot='sidebar-inner'], [data-mobile='true'][data-sidebar='sidebar'])
				:is(
					[data-sidebar='menu-button'],
					[data-sidebar='menu-action'],
					[data-sidebar='menu-sub-button'],
					[data-sidebar='header'] :is(a, button),
					#user-menu-trigger
				):not([data-tour-current])
		) {
		opacity: 0.32;
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html[data-tour-active] [data-sidebar]) {
			transition: opacity 150ms;
		}
	}

	:global([data-tour-current]) {
		background: var(--background) !important;
		box-shadow:
			0 1px 3px oklch(0 0 0 / 10%),
			0 0 0 1px var(--border);
		font-weight: 500;
	}
</style>
