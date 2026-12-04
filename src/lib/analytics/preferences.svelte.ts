import { createContext } from 'svelte';
import type { AnalyticsController, AnalyticsState } from './controller';
import type { AnalyticsConfig } from './config';

export class AnalyticsPreferences {
	state = $state<AnalyticsState>({ enabled: false, status: 'pending', bannerOpen: false });
	#controller: AnalyticsController | undefined;

	constructor(readonly config: AnalyticsConfig) {
		this.state.enabled = config.enabled;
	}

	attach(controller: AnalyticsController): () => void {
		this.#controller = controller;
		const unsubscribe = controller.subscribe((next) => {
			this.state = next;
		});
		return () => {
			unsubscribe();
			this.#controller = undefined;
		};
	}

	/** Returns false when the choice could not be stored in this browser. */
	allow(): boolean {
		return this.#controller?.grant() ?? false;
	}

	/** Returns false when the choice could not be stored; analytics is still off here. */
	decline(): boolean {
		return this.#controller?.deny() ?? false;
	}

	open(): void {
		this.#controller?.openPreferences();
	}

	close(): void {
		this.#controller?.closePreferences();
	}
}

const [get, set] = createContext<AnalyticsPreferences>();
export const analyticsPreferencesContext = { get, set };
