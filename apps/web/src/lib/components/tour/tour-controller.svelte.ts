import type { ComponentProps } from 'svelte';
import type { Root as SidebarRoot, useSidebar } from '@repo/ui/src/components/ui/sidebar/index.ts';
import { documentReloading } from '#lib/hooks/document-reload.js';
import {
	admit,
	documentAdmission,
	type AdmissionSignals,
	type SkipReason,
	type StatusSignal
} from './admission';
import { stepsFor, type Tour, type TourOutcome, type TourStep } from './tours';

export type TourIdentity = { userId: string; role: string | undefined };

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
	status(userId: string): Promise<TourOutcome | null>;
	finish(userId: string, outcome: TourOutcome): Promise<unknown>;
	finishFailed(): void;
};

type Surface = 'desktop' | 'mobile';

export type TourRun = {
	id: number;
	trigger: 'auto' | 'menu';
	userId: string;
	steps: TourStep[];
	index: number;
	surface: Surface;
	openedSheet: boolean;
	origin: HTMLElement | null;
	phase: 'preparing' | 'showing';
};

type SheetHandlers = NonNullable<ComponentProps<typeof SidebarRoot>['mobileSheetContentProps']>;

const ANCHOR_WAIT_MS = 2000;
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
	#finishing = $state(false);
	#shell: TourShell | null = null;
	#runs = 0;
	#requests = 0;
	#closeFocus: HTMLElement | null | undefined;
	#status: { userId: string; value: StatusSignal } | null = $state(null);
	#autoPending = false;

	constructor(
		readonly tour: Tour,
		readonly backend: TourBackend
	) {}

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
		return () => {
			this.#requests++;
			this.abort();
			if (this.#autoPending) documentAdmission.settle({ kind: 'skipped', reason: 'cancelled' });
			this.#shell = null;
		};
	}

	admit(signals: () => AdmissionSignals): void {
		if (documentAdmission.settled || this.#autoPending) return;
		const current = signals();
		const session = current.session;
		if (session !== 'pending' && !session.impersonated && this.#status?.userId !== session.userId) {
			this.#requestStatus(session.userId);
		}
		const status =
			session !== 'pending' && this.#status?.userId === session.userId
				? this.#status.value
				: 'pending';
		const verdict = admit(current, status, documentAdmission.inputSeen);
		if (verdict === 'waiting') return;
		if (verdict !== 'eligible') {
			documentAdmission.settle(verdict);
			return;
		}
		if (session === 'pending') return;
		this.#autoPending = true;
		void this.#start('auto', session, () => admit(signals(), status, documentAdmission.inputSeen))
			.then((started) => {
				if (!this.#autoPending) return;
				documentAdmission.settle(
					started === true ? { kind: 'started' } : { kind: 'skipped', reason: started }
				);
			})
			.finally(() => {
				this.#autoPending = false;
			});
	}

	#requestStatus(userId: string): void {
		this.#status = { userId, value: 'pending' };
		this.backend.status(userId).then(
			(value) => {
				if (this.#status?.userId === userId) this.#status = { userId, value };
			},
			() => {
				if (this.#status?.userId === userId) this.#status = { userId, value: 'refused' };
			}
		);
	}

	identityChanged(userId: string | null): void {
		if (this.#status && this.#status.userId !== userId) this.#status = null;
		if (this.run && this.run.userId !== userId) {
			this.#requests++;
			this.abort();
		}
	}

	requestStart(): void {
		const request = ++this.#requests;
		requestAnimationFrame(() => {
			if (request !== this.#requests) return;
			const identity = this.#shell?.identity();
			if (!identity || this.#finishing) return;
			if (this.#autoPending) {
				this.#autoPending = false;
				documentAdmission.settle({ kind: 'skipped', reason: 'cancelled' });
			}
			void this.#start('menu', identity);
		});
	}

	async #start(
		trigger: TourRun['trigger'],
		identity: TourIdentity,
		recheck?: () => ReturnType<typeof admit>
	): Promise<true | SkipReason> {
		const shell = this.#shell;
		if (!shell) return 'cancelled';
		const surface: Surface = shell.sidebar.isMobile ? 'mobile' : 'desktop';
		if (surface === 'desktop' && !shell.sidebar.open) return 'collapsed';
		this.abort();
		const id = ++this.#runs;
		const openedSheet = surface === 'mobile' && !shell.sidebar.openMobile;
		const active = document.activeElement;
		this.run = {
			id,
			trigger,
			userId: identity.userId,
			steps: stepsFor(this.tour, identity.role),
			index: 0,
			surface,
			openedSheet,
			origin: active instanceof HTMLElement && active !== document.body ? active : null,
			phase: 'preparing'
		};
		if (openedSheet) shell.sidebar.setOpenMobile(true);
		const ready = await this.#anchorsReady(id, surface);
		if (this.run?.id !== id) return 'cancelled';
		if (!ready) {
			this.abort();
			return 'anchors';
		}
		const verdict = recheck?.();
		if (verdict !== undefined && verdict !== 'eligible') {
			this.abort();
			return verdict === 'waiting' || verdict.kind !== 'skipped' ? 'cancelled' : verdict.reason;
		}
		this.run.phase = 'showing';
		return true;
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
		if (run.index === run.steps.length - 1) this.#end('completed', true);
		else run.index += 1;
	}

	back(): void {
		if (this.run?.phase === 'showing' && this.run.index > 0) this.run.index -= 1;
	}

	dismiss(): void {
		if (this.run?.phase === 'showing') this.#end('dismissed', true);
		else this.abort();
	}

	navigated(pathnameChanged: boolean): void {
		if (!this.run || !pathnameChanged) return;
		if (this.run.phase === 'showing' && !documentReloading()) this.#end('dismissed', false);
		else this.abort();
	}

	abort(): void {
		const run = this.run;
		if (!run) return;
		const shell = this.#shell;
		const card = shell?.card();
		const focusInCard = !!card && card.contains(document.activeElement);
		this.#leave(run);
		if (!shell) return;
		if (run.openedSheet && shell.sidebar.openMobile) shell.sidebar.setOpenMobile(false);
		if (focusInCard) {
			const target =
				shell.sidebar.isMobile && shell.sidebar.openMobile
					? (shell.sheet()?.querySelector<HTMLElement>('#user-menu-trigger') ?? null)
					: document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
			requestAnimationFrame(() => target?.focus());
		}
	}

	#leave(run: TourRun): void {
		if (this.run?.id === run.id) this.run = null;
		clearHighlight();
	}

	#end(outcome: TourOutcome, local: boolean): void {
		const run = this.run;
		const shell = this.#shell;
		if (!run || !shell) return;
		this.#leave(run);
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
		this.#finishing = true;
		this.backend
			.finish(userId, outcome)
			.then(
				() => {},
				() => this.backend.finishFailed()
			)
			.finally(() => {
				this.#finishing = false;
			});
	}
}
