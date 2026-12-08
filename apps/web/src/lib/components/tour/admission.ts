import { browser } from '$app/env';
import type { AnalyticsConfig } from '#lib/analytics/config.js';
import type { AnalyticsState } from '#lib/analytics/controller.js';
import type { TourStatus } from './tours';

export type SkipReason =
	| 'input'
	| 'consent'
	| 'passkey'
	| 'impersonating'
	| 'collapsed'
	| 'status'
	| 'anchors'
	| 'cancelled';

export type Admission =
	{ kind: 'started' } | { kind: 'finished-before' } | { kind: 'skipped'; reason: SkipReason };

export type AdmissionSignals = {
	session: 'pending' | { userId: string; role: string | undefined; impersonated: boolean };
	passkey: 'pending' | 'none' | 'offer';
	consent: 'pending' | 'settled' | 'banner';
	sidebarCollapsed: boolean;
};

export function consentSignal(
	config: AnalyticsConfig,
	state: Pick<AnalyticsState, 'status' | 'bannerOpen'>
): AdmissionSignals['consent'] {
	if (!config.enabled) return 'settled';
	if (state.bannerOpen) return 'banner';
	return state.status === 'pending' ? 'pending' : 'settled';
}

export type StatusSignal = 'pending' | 'refused' | TourStatus;

export function admit(
	signals: AdmissionSignals,
	status: StatusSignal,
	inputSeen: boolean
): 'waiting' | 'eligible' | Admission {
	if (inputSeen) return { kind: 'skipped', reason: 'input' };
	if (signals.consent === 'banner') return { kind: 'skipped', reason: 'consent' };
	if (signals.passkey === 'offer') return { kind: 'skipped', reason: 'passkey' };
	if (signals.sidebarCollapsed) return { kind: 'skipped', reason: 'collapsed' };
	if (signals.session !== 'pending' && signals.session.impersonated) {
		return { kind: 'skipped', reason: 'impersonating' };
	}
	if (
		signals.session === 'pending' ||
		signals.passkey === 'pending' ||
		signals.consent === 'pending' ||
		status === 'pending'
	) {
		return 'waiting';
	}
	if (status === 'refused') return { kind: 'skipped', reason: 'status' };
	if (status === 'completed' || status === 'dismissed') return { kind: 'finished-before' };
	return 'eligible';
}

let inputSeen = false;
let settled: Admission | null = null;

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
			admission.kind === 'skipped' ? `skipped-${admission.reason}` : admission.kind;
	}
};
