import type { ConvexLocalOptions } from 'convex-vite-plugin';

export const LOCAL_CONVEX_BINARY_VERSION =
	'precompiled-2026-11-14-d63233b' satisfies `precompiled-${string}`;

export const LOCAL_CONVEX_BINARY_ASSETS = {
	'precompiled-2026-11-14-d63233b/convex-local-backend-aarch64-apple-darwin.zip': {
		id: 745930886,
		digest: 'sha256:3f8b74226cfb1b021bc20d1bec7cf7d049916e1778f16c41452d17fa920ca00d'
	},
	'precompiled-2026-11-14-d63233b/convex-local-backend-x86_64-apple-darwin.zip': {
		id: 745953130,
		digest: 'sha256:7f9ab5989f461ba5a0dd49bfcea34655426e5954195321f25308fa4373add9b2'
	},
	'precompiled-2026-11-14-d63233b/convex-local-backend-aarch64-unknown-linux-gnu.zip': {
		id: 745921459,
		digest: 'sha256:e97dee77af7d08e59bc12f308e2fef865e55dcb7e3af81a2cdc3048bf2016baa'
	},
	'precompiled-2026-11-14-d63233b/convex-local-backend-x86_64-unknown-linux-gnu.zip': {
		id: 745916938,
		digest: 'sha256:a7d2ce90600ea364c9e9f8398f55c4615def226637ea355b142113bb6b66cd20'
	},
	'precompiled-2026-11-14-d63233b/convex-local-backend-x86_64-pc-windows-msvc.zip': {
		id: 745943415,
		digest: 'sha256:28065363a75a3e69a34ea4525d92dd40de3ba4e10c09216f489c6913422abfe6'
	}
} satisfies Record<
	`${typeof LOCAL_CONVEX_BINARY_VERSION}/convex-local-backend-${string}.zip`,
	NonNullable<ConvexLocalOptions['binaryAssets']>[string]
>;

export const LOCAL_CONVEX_READY_TIMEOUT_MS = 60_000;
