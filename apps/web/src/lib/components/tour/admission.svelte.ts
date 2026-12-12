import { browser } from '$app/env';
import type { Ahead } from '#lib/interruptions.svelte.ts';
import type { TourStatus } from './tours';

export type SkipReason =
	'input' | 'impersonating' | 'collapsed' | 'status' | 'anchors' | 'cancelled';

export type Admission =
	| { kind: 'started' }
	| { kind: 'finished-before' }
	| { kind: 'skipped'; reason: SkipReason }
	| { kind: 'yielded'; to: string };

export type AdmissionSignals = {
	session: 'pending' | { userId: string; role: string | undefined; impersonated: boolean };
	interruptions: Ahead[];
	sidebarCollapsed: boolean;
};

export type StatusSignal = 'pending' | 'refused' | TourStatus;

export function admit(
	signals: AdmissionSignals,
	status: StatusSignal,
	inputSeen: boolean
): 'waiting' | 'eligible' | Admission {
	if (inputSeen) return { kind: 'skipped', reason: 'input' };
	const shown = signals.interruptions.find((interruption) => interruption.want === 'show');
	if (shown) return { kind: 'yielded', to: shown.id };
	if (signals.sidebarCollapsed) return { kind: 'skipped', reason: 'collapsed' };
	if (signals.session !== 'pending' && signals.session.impersonated) {
		return { kind: 'skipped', reason: 'impersonating' };
	}
	if (signals.session === 'pending' || signals.interruptions.length > 0 || status === 'pending') {
		return 'waiting';
	}
	if (status === 'refused') return { kind: 'skipped', reason: 'status' };
	if (status === 'completed' || status === 'dismissed') return { kind: 'finished-before' };
	return 'eligible';
}

let inputSeen = false;
let settled = $state.raw<Admission | null>(null);

if (browser) {
	const seen = () => {
		inputSeen = true;
	};
	window.addEventListener('keydown', seen, { capture: true, once: true });
	window.addEventListener('pointerdown', seen, { capture: true, once: true });
}

export const documentAdmission = {
	get inputSeen() {
		return inputSeen;
	},
	get settled() {
		return settled;
	},
	settle(admission: Admission) {
		if (settled) return;
		settled = admission;
		document.documentElement.dataset.tourAdmission =
			admission.kind === 'skipped'
				? `skipped-${admission.reason}`
				: admission.kind === 'yielded'
					? `skipped-${admission.to}`
					: admission.kind;
	}
};
