import type { KnipConfig } from 'knip';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const e2eFiles = existsSync(join(import.meta.dirname, 'playwright.config.ts'))
	? ['e2e/**/*.ts']
	: [];

export default {
	entry: [
		// SvelteKit file-system routing
		'src/routes/**/+{page,layout,server,error}.{svelte,ts}',
		'src/routes/**/+{page,layout}.server.ts',

		// Kit loads this registry by convention. Nothing imports it.
		'src/env.ts',
		'src/lib/server/worker-env.cloudflare.ts',

		// The jsrepo CLI loads its config by file name.
		'jsrepo.config.ts',

		// Convex backend: every export is an entry point consumed by the Convex runtime
		// The local Better Auth component: Convex deploys every module in it as well
		// The Confect CLI imports every group implementation from its generated registration.
		// Scripts and test infrastructure
		'scripts/*.ts',
		'scripts/deploy/delete-preview.ts',
		'scripts/release/{prepare,after-push,stack-inputs}.ts',
		...e2eFiles,
		'src/lib/server/test-fixtures/*.ts',
		// The unit harness that tests import: every project keeps it, with or without tests.
		'src/lib/effect/*.ts',
		// Loaded by the browser fixture checks through Vite's browser entry, not a static import.
		'src/lib/components/tables/test-fixtures/TableScrollHarness.svelte',
		'src/lib/components/test-fixtures/StreamdownOverlayHarness.svelte',

		// Targets of Svelte dynamic imports ({#await import(...)} in customer-support.svelte and
		// global-search-shell.svelte, await import() in lazy-customer-support.svelte), which
		// knip cannot trace. Naming the roots lets it check everything below them.
		'src/lib/components/customer-support/customer-support.svelte',
		'src/lib/components/customer-support/screenshot-editor/ScreenshotEditor.svelte',
		'src/lib/components/global-search/command-menu.svelte',

		// Chat example intended for copying and adaptation. No route imports it, so naming
		// it as an entry keeps it available while the rest of src/lib/chat stays checked.
		'src/lib/chat/examples/SimpleChat.svelte'
	],
	project: ['src/**/*.{ts,svelte}', 'src/lib/security/csp.js', 'scripts/**/*.ts', ...e2eFiles],
	ignore: [
		// Email templates are loaded through vite.ssrLoadModule in scripts/build-emails.ts,
		// never imported statically.
		// Fixture trees read from disk by scripts/convex-surface.test.ts, not imported.
		// Scaffolded UI component libraries, installed for future use.
		'src/lib/components/prompt-kit/**',
		// shadcn UI components installed via CLI and kept available for use.
		// Template block kept as a starting point; not mounted by any route.
		'src/blocks/team/team-two.svelte'
	],
	ignoreDependencies: [
		// Tailwind v4 plugins referenced via CSS @plugin, not JS imports.
		'@tailwindcss/typography',
		'tw-animate-css',
		'tailwindcss',
		'esm-env',
		// Imported by src/lib/components/ui/primitives.css for the shimmer and scroll-fade utilities.
		'shadcn-svelte',
		// Loaded by @sveltejs/adapter-auto when deploying to Vercel; the Vercel path stays
		// alive through .github/workflows/e2e-preview-vercel.yml and vercel.json.
		'@sveltejs/adapter-vercel',
		'cloudflare'
	],
	ignoreBinaries: [],
	ignoreIssues: { 'src/lib/docs/starter-pages.ts': ['files'] },
	ignoreExportsUsedInFile: true,
	rules: {
		// shadcn barrel re-exports and Valibot schema types are part of the API surface.
		exports: 'warn',
		types: 'warn'
	}
} satisfies KnipConfig;
