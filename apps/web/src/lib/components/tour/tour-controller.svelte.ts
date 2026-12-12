import type { ComponentProps } from 'svelte';
import type { Root as SidebarRoot, useSidebar } from '@repo/ui/src/components/ui/sidebar/index.ts';
import { captureAnalyticsEvent } from '#lib/analytics/client.ts';
import { documentReloading } from '#lib/hooks/document-reload.js';
import { readItem, removeItem, writeItem } from '#lib/storage/web-storage.ts';
import {
	admit,
	documentAdmission,
	type Admission,
	type AdmissionSignals,
	type SkipReason,
	type StatusSignal
} from './admission.svelte.ts';
import {
	stepsFor,
	type Tour,
	type TourOutcome,
	type TourStatus,
	type TourStep,
	type TourStepId
} from './tours';

export type TourIdentity = { userId: string; role: string | undefined; session: string };

export type TourShell = {
	sidebar: Pick<
		ReturnType<typeof useSidebar>,
		'isMobile' | 'open' | 'openMobile' | 'setOpenMobile'
	>;
	identity(): TourIdentity | null;
	sheet(): HTMLElement | null;
	card(): HTMLElement | null;
};

export type TourBackend = {
	status(userId: string): Promise<TourStatus>;
	progress(userId: string, step: TourStepId): Promise<unknown>;
	finish(userId: string, outcome: TourOutcome): Promise<unknown>;
	finishFailed(): void;
};

type Surface = 'desktop' | 'mobile';

export type TourRun = {
	id: number;
	trigger: 'auto' | 'menu';
	userId: string;
	roleScope: 'admin' | 'member';
	steps: TourStep[];
	index: number;
	furthest: number;
	surface: Surface;
	openedSheet: boolean;
	origin: HTMLElement | null;
	phase: 'preparing' | 'showing';
};

type TourEvents = {
	product_tour_started: Record<never, never>;
	product_tour_step_viewed: { step_number: number };
	product_tour_finished: { outcome: TourOutcome; step_number: number };
};

type SheetHandlers = NonNullable<ComponentProps<typeof SidebarRoot>['mobileSheetContentProps']>;

const ANCHOR_WAIT_MS = 2000;
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

const skip = (reason: SkipReason): Admission => ({ kind: 'skipped', reason });

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function anchorScope(shell: TourShell, surface: Surface): HTMLElement | null {
	return surface === 'mobile'
		? shell.sheet()
		: document.querySelector<HTMLElement>('[data-slot="sidebar-inner"]');
}

function insideViewport(rect: DOMRect): boolean {
	return (
		rect.width > 0 &&
		rect.height > 0 &&
		rect.top >= 0 &&
		rect.left >= 0 &&
		rect.bottom <= window.innerHeight &&
		rect.right <= window.innerWidth
	);
}

export function usableAnchor(scope: HTMLElement | null, selector: string): HTMLElement | null {
	const anchor = scope?.querySelector<HTMLElement>(selector) ?? null;
	if (!anchor?.isConnected || !anchor.checkVisibility()) return null;
	const rect = anchor.getBoundingClientRect();
	if (!insideViewport(rect)) return null;
	const scroller = anchor.closest<HTMLElement>('[data-sidebar="content"]');
	if (scroller) {
		const bounds = scroller.getBoundingClientRect();
		if (rect.top < bounds.top || rect.bottom > bounds.bottom) return null;
	}
	return anchor;
}

function focusable(element: HTMLElement | null, scope: Element | null): element is HTMLElement {
	return (
		!!element &&
		element.isConnected &&
		element.checkVisibility() &&
		element.matches(FOCUSABLE) &&
		(!scope || scope.contains(element))
	);
}

function clearHighlight(): void {
	delete document.documentElement.dataset.tourActive;
	for (const element of document.querySelectorAll('[data-tour-current]')) {
		element.removeAttribute('data-tour-current');
	}
}

export class AppTour {
	run = $state<TourRun | null>(null);
	#finishing: number | null = null;
	#shell: TourShell | null = null;
	#runs = 0;
	#requests = 0;
	#generation = 0;
	#identity: string | null = null;
	#statusRequests = 0;
	#closeFocus: HTMLElement | null | undefined;
	#cardFocused = false;
	#status: { userId: string; request: number; value: StatusSignal } | null = $state(null);
	#autoPending = false;
	#readmit: (() => void) | null = null;

	constructor(
		readonly tour: Tour,
		readonly backend: TourBackend
	) {}

	get #finishedKey(): string {
		return `tour:${this.tour.id}:finished-by`;
	}

	/** True when this browser saw the user finish the tour; the server status still decides. */
	finishedBy(userId: string | undefined): boolean {
		return userId !== undefined && readItem('local', this.#finishedKey) === userId;
	}

	#remember(userId: string, status: StatusSignal): void {
		if (status === 'completed' || status === 'dismissed')
			writeItem('local', this.#finishedKey, userId);
		else if (status !== 'pending' && readItem('local', this.#finishedKey) === userId) {
			removeItem('local', this.#finishedKey);
		}
	}

	get holdsMobileSheet(): boolean {
		return this.run?.surface === 'mobile';
	}

	get step(): TourStep | null {
		return this.run?.phase === 'showing' ? (this.run.steps[this.run.index] ?? null) : null;
	}

	readonly sheetContentProps: SheetHandlers = {
		onEscapeKeydown: (event) => {
			if (!this.holdsMobileSheet) return;
			event.preventDefault();
			this.dismiss();
		},
		onInteractOutside: (event) => {
			if (this.holdsMobileSheet) event.preventDefault();
		},
		onCloseAutoFocus: (event) => {
			const target = this.#closeFocus;
			if (target === undefined) return;
			this.#closeFocus = undefined;
			event.preventDefault();
			target?.focus();
		}
	};

	connect(shell: TourShell): () => void {
		this.#shell = shell;
		const input = () => this.#readmit?.();
		window.addEventListener('keydown', input, { capture: true });
		window.addEventListener('pointerdown', input, { capture: true });
		return () => {
			window.removeEventListener('keydown', input, { capture: true });
			window.removeEventListener('pointerdown', input, { capture: true });
			this.#readmit = null;
			this.#supersede();
			this.abort();
			this.#shell = null;
		};
	}

	admit(signals: () => AdmissionSignals): void {
		this.#readmit = () => this.admit(signals);
		if (documentAdmission.settled || this.#autoPending) return;
		const current = signals();
		const session = current.session;
		if (session !== 'pending' && !session.impersonated && this.#status?.userId !== session.userId) {
			this.#requestStatus(session.userId);
		}
		const verdict = admit(current, this.#statusOf(current), documentAdmission.inputSeen);
		if (verdict === 'waiting') return;
		if (verdict !== 'eligible') {
			documentAdmission.settle(verdict);
			return;
		}
		if (session === 'pending') return;
		this.#autoPending = true;
		const generation = this.#generation;
		void this.#start('auto', session, () => {
			const now = signals();
			if (generation !== this.#generation) return 'waiting';
			return admit(now, this.#statusOf(now), documentAdmission.inputSeen);
		})
			.then((admission) => {
				if (!this.#autoPending || generation !== this.#generation) return;
				documentAdmission.settle(admission);
			})
			.finally(() => {
				if (generation === this.#generation) this.#autoPending = false;
			});
	}

	#statusOf({ session }: AdmissionSignals): StatusSignal {
		return session !== 'pending' && this.#status?.userId === session.userId
			? this.#status.value
			: 'pending';
	}

	#requestStatus(userId: string): void {
		const request = ++this.#statusRequests;
		this.#status = { userId, request, value: 'pending' };
		const answer = (value: StatusSignal) => {
			if (this.#status?.request !== request) return;
			this.#status = { userId, request, value };
			if (value !== 'refused') this.#remember(userId, value);
		};
		this.backend.status(userId).then(answer, () => answer('refused'));
	}

	#cancelAdmission(): void {
		if (!documentAdmission.settled && (this.#autoPending || this.#status)) {
			documentAdmission.settle({ kind: 'skipped', reason: 'cancelled' });
		}
		this.#autoPending = false;
	}

	#supersede(): void {
		this.#cancelAdmission();
		this.#generation++;
		this.#requests++;
		this.#status = null;
		this.#finishing = null;
	}

	/** Skips an undecided automatic start for this page load; a starting or open run stays. */
	giveWay(): void {
		if (!documentAdmission.settled && !this.#autoPending && !this.run) {
			documentAdmission.settle({ kind: 'skipped', reason: 'status' });
		}
	}

	identityChanged(key: string | null): void {
		const previous = this.#identity;
		this.#identity = key;
		if (previous === null || previous === key) return;
		this.#supersede();
		this.abort();
	}

	requestStart(): () => void {
		const request = ++this.#requests;
		const identity = this.#shell?.identity() ?? null;
		return () =>
			requestAnimationFrame(() => {
				if (!identity || request !== this.#requests || this.#finishing !== null) return;
				documentAdmission.settle({ kind: 'skipped', reason: 'cancelled' });
				this.#autoPending = false;
				void this.#start('menu', identity);
			});
	}

	cardFocus(inside: boolean): void {
		this.#cardFocused = inside;
	}

	async #start(
		trigger: TourRun['trigger'],
		identity: Pick<TourIdentity, 'userId' | 'role'>,
		recheck?: () => ReturnType<typeof admit>
	): Promise<Admission> {
		const shell = this.#shell;
		if (!shell) return skip('cancelled');
		const surface: Surface = shell.sidebar.isMobile ? 'mobile' : 'desktop';
		if (surface === 'desktop' && !shell.sidebar.open) return skip('collapsed');
		this.abort();
		this.#closeFocus = undefined;
		const id = ++this.#runs;
		const openedSheet = surface === 'mobile' && !shell.sidebar.openMobile;
		const active = document.activeElement;
		const steps = stepsFor(this.tour, identity.role);
		const resume = trigger === 'auto' ? this.#storedStep(identity.userId) : undefined;
		const index = Math.max(
			0,
			steps.findIndex((step) => step.id === resume)
		);
		this.run = {
			id,
			trigger,
			userId: identity.userId,
			roleScope: identity.role === 'admin' ? 'admin' : 'member',
			steps,
			index,
			furthest: index,
			surface,
			openedSheet,
			origin: active instanceof HTMLElement && active !== document.body ? active : null,
			phase: 'preparing'
		};
		if (openedSheet) shell.sidebar.setOpenMobile(true);
		const ready = await this.#anchorsReady(id, surface);
		if (this.run?.id !== id) return skip('cancelled');
		if (!ready) {
			this.abort();
			return skip('anchors');
		}
		const verdict = recheck?.();
		if (verdict !== undefined && verdict !== 'eligible') {
			this.abort();
			return verdict !== 'waiting' && (verdict.kind === 'skipped' || verdict.kind === 'yielded')
				? verdict
				: skip('cancelled');
		}
		this.run.phase = 'showing';
		this.#track(this.run, 'product_tour_started', {});
		this.#track(this.run, 'product_tour_step_viewed', { step_number: index + 1 });
		this.#shown(this.run);
		return { kind: 'started' };
	}

	#storedStep(userId: string): string | undefined {
		const value = this.#status?.userId === userId ? this.#status.value : null;
		return typeof value === 'object' && value !== null ? value.step : undefined;
	}

	#track<Event extends keyof TourEvents>(
		run: TourRun,
		event: Event,
		properties: TourEvents[Event]
	): void {
		captureAnalyticsEvent(event, {
			tour_id: this.tour.id,
			trigger: run.trigger,
			step_count: run.steps.length,
			role_scope: run.roleScope,
			...properties
		});
	}

	#shown(run: TourRun): void {
		const step = run.steps[run.index];
		if (step) this.backend.progress(run.userId, step.id).catch(() => {});
	}

	async #anchorsReady(id: number, surface: Surface): Promise<boolean> {
		const deadline = performance.now() + ANCHOR_WAIT_MS;
		while (this.run?.id === id && this.#shell) {
			const scope = anchorScope(this.#shell, surface);
			if (this.run.steps.every((step) => usableAnchor(scope, step.anchor))) return true;
			if (performance.now() > deadline) return false;
			await frame();
		}
		return false;
	}

	anchor(): HTMLElement | null {
		const step = this.step;
		if (!step || !this.run || !this.#shell) return null;
		return usableAnchor(anchorScope(this.#shell, this.run.surface), step.anchor);
	}

	next(): void {
		const run = this.run;
		if (!run || run.phase !== 'showing') return;
		if (run.index === run.steps.length - 1) {
			this.#end('completed', true);
			return;
		}
		run.index += 1;
		if (run.index > run.furthest) {
			run.furthest = run.index;
			this.#track(run, 'product_tour_step_viewed', { step_number: run.index + 1 });
		}
		this.#shown(run);
	}

	back(): void {
		const run = this.run;
		if (run?.phase !== 'showing' || run.index === 0) return;
		run.index -= 1;
		this.#shown(run);
	}

	dismiss(): void {
		if (this.run?.phase === 'showing') this.#end('dismissed', true);
		else this.abort();
	}

	desktopEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		if (this.run?.phase !== 'showing' || this.run.surface !== 'desktop') return;
		event.preventDefault();
		this.dismiss();
	}

	navigated(pathnameChanged: boolean): void {
		if (!pathnameChanged) return;
		this.#cancelAdmission();
		this.#requests++;
		const run = this.run;
		if (!run) return;
		if (run.surface === 'mobile' && this.#shell?.sidebar.openMobile) this.#closeFocus = null;
		if (run.phase === 'showing' && !documentReloading()) this.#end('dismissed', false);
		else this.abort();
	}

	abort(): void {
		const run = this.run;
		if (!run) return;
		const shell = this.#shell;
		this.#leave(run);
		if (shell && run.openedSheet && shell.sidebar.openMobile) {
			if (shell.sheet()) this.#closeFocus = null;
			shell.sidebar.setOpenMobile(false);
		}
	}

	lost(): void {
		const shell = this.#shell;
		const hadFocus = this.#cardFocused;
		if (!this.run || !shell) return;
		this.abort();
		if (!hadFocus) return;
		requestAnimationFrame(() => {
			const active = document.activeElement;
			if (active && active !== document.body) return;
			const target =
				shell.sidebar.isMobile && shell.sidebar.openMobile
					? (shell.sheet()?.querySelector<HTMLElement>('#user-menu-trigger') ?? null)
					: document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
			if (focusable(target, null)) target.focus();
		});
	}

	#leave(run: TourRun): void {
		if (this.run?.id === run.id) this.run = null;
		this.#cardFocused = false;
		clearHighlight();
	}

	#end(outcome: TourOutcome, local: boolean): void {
		const run = this.run;
		const shell = this.#shell;
		if (!run || !shell) return;
		this.#leave(run);
		this.#track(run, 'product_tour_finished', { outcome, step_number: run.index + 1 });
		this.#finish(run.userId, outcome);
		if (!local) return;
		const sheet = run.surface === 'mobile' ? shell.sheet() : null;
		const closesSheet = run.openedSheet && shell.sidebar.isMobile && shell.sidebar.openMobile;
		const keptSheet = closesSheet ? null : sheet;
		const originUsable =
			focusable(run.origin, keptSheet) && !(closesSheet && sheet?.contains(run.origin));
		const target = originUsable
			? run.origin
			: keptSheet
				? keptSheet.querySelector<HTMLElement>('#user-menu-trigger')
				: document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
		if (closesSheet) {
			this.#closeFocus = target;
			shell.sidebar.setOpenMobile(false);
		} else {
			requestAnimationFrame(() => target?.focus());
		}
	}

	#finish(userId: string, outcome: TourOutcome): void {
		const generation = this.#generation;
		this.#finishing = generation;
		this.#remember(userId, outcome);
		this.backend
			.finish(userId, outcome)
			.then(
				() => {},
				() => {
					if (generation === this.#generation) this.backend.finishFailed();
				}
			)
			.finally(() => {
				if (this.#finishing === generation) this.#finishing = null;
			});
	}
}
