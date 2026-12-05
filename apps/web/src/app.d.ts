// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			token: string | undefined;
			visitorToken: string | undefined;
			sidebarOpen: boolean;
			publicAuthSnapshot: boolean;
		}
		// interface PageData {}
		// interface PageState {}
		interface Platform {
			env?: { CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string } };
		}
	}

	/** The deploy recovery the inline script in src/app.html installs. */
	interface DeployRecovery {
		/**
		 * Asks `keepPage` before a failed chunk import reloads the page; returning
		 * true keeps it. Returns the matching detach.
		 */
		hold(keepPage: () => boolean): () => void;
	}

	interface Window {
		__deployRecovery: DeployRecovery;
		/** Exposed by the E2E guard (e2e/utils/test.ts) on the contexts a test drives. */
		__e2eReportClientError?: (message: string) => void;
	}
}

export {};
