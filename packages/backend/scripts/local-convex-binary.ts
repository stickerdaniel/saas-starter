import type { PinnedAsset } from 'convex-vite';

export const LOCAL_CONVEX_BINARY_VERSION =
	'precompiled-2026-12-11-e6ab18c' satisfies `precompiled-${string}`;

export const LOCAL_CONVEX_BINARY_ASSETS = {
	'precompiled-2026-12-11-e6ab18c/convex-local-backend-aarch64-apple-darwin.zip': {
		id: 864870916,
		digest: 'sha256:56ee5aa9e64abdd4b3d819bc2f5d278147a3c2db4cb92027304645773deaefc9'
	},
	'precompiled-2026-12-11-e6ab18c/convex-local-backend-x86_64-apple-darwin.zip': {
		id: 865018606,
		digest: 'sha256:9a147e2d7e05320a7d1ce216d67f97de33fd150e91528df6441283eadbeacf45'
	},
	'precompiled-2026-12-11-e6ab18c/convex-local-backend-aarch64-unknown-linux-gnu.zip': {
		id: 864863970,
		digest: 'sha256:5d10d3757e2268dff79658b22ed3b8db49f462f658cf8f986d325e5e5d1d5f21'
	},
	'precompiled-2026-12-11-e6ab18c/convex-local-backend-x86_64-unknown-linux-gnu.zip': {
		id: 864863365,
		digest: 'sha256:88b9ca3c9aaad840a42ea286d7df28d043af43f0c4fb58a21c80e5d9ed31af3e'
	},
	'precompiled-2026-12-11-e6ab18c/convex-local-backend-x86_64-pc-windows-msvc.zip': {
		id: 864926126,
		digest: 'sha256:6c8c4eca22c5ec56e3b8655c3b4bb6f08a2a231711c71b17ace6d07f3728b00f'
	}
} satisfies Record<
	`${typeof LOCAL_CONVEX_BINARY_VERSION}/convex-local-backend-${string}.zip`,
	PinnedAsset
>;

export const LOCAL_CONVEX_READY_TIMEOUT_MS = 60_000;

/**
 * Environment of a throwaway backend whose run proves no speed. By default the backend allows 4 s
 * to load the pushed modules and 1 s to run a query or mutation, which a busy machine exceeds.
 */
export const LOCAL_CONVEX_PATIENT_LIMITS = {
	ISOLATE_ANALYZE_USER_TIMEOUT_SECONDS: '60',
	DATABASE_UDF_USER_TIMEOUT_SECONDS: '30'
};
