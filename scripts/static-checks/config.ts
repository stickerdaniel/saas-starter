// Matches the CI static-checks.yml exclusions
export const CONFIG = {
	ignorePaths: ['references/', 'scratch/'],
	misspell: {
		ignore: [
			'node_modules/',
			'.git/',
			'.svelte-kit/',
			'references/',
			'apps/web/third-party-notices/'
		]
	},
	bannedPatterns: {
		/** shadcn v1 and Tailwind v3 tokens and legacy class names */
		deprecated:
			/ring-offset-background|ring-offset-foreground|text-destructive-foreground|flex-shrink-0|bg-gradient-to-/,
		/** animate-spin without the motion-safe: prefix (WCAG 2.3.3); longer animate-spin-* names pass */
		bareAnimateSpin: /(?<!motion-safe:)animate-spin(?![\w-])/,
		/**
		 * Static value imports/re-exports of the Sentry SDK under src/. They defeat
		 * dead-code elimination when PUBLIC_SENTRY_DSN is unset and ship the SDK to
		 * first paint. Lazy-load via #lib/monitoring/sentry instead; `import type`
		 * stays allowed (erased at build time).
		 */
		staticSentryImport: /(?:import|export)\s+(?!type[\s{])[^'"]*from\s*['"]@sentry\/sveltekit['"]/,
		/**
		 * Shell-string spawning. Build argument arrays and use spawn-style helpers
		 * instead (see runCommand in scripts/process/command-runner.ts). Scope: this
		 * scanner covers the source each owner's banned-pattern route names (full runs
		 * glob that set; --staged and file-argument runs filter the given files down to it).
		 */
		execSync: /\bexecSync\s*\(/,
		/**
		 * Ungated Tolgee apiKey in the root layout. Passed straight to
		 * tolgeeBuilder.init, the key survives DCE, so Vite inlines it into the
		 * deployed client bundle and production and preview builds fetch translations
		 * from the Tolgee server at runtime. The gate is import.meta.env.DEV (see
		 * src/routes/+layout.svelte), which eliminates the key and its value from
		 * non-dev builds. The gated form reads `import.meta.env.DEV ?` right after the
		 * colon, so this pattern only matches the unguarded assignment.
		 */
		ungatedTolgeeApiKey: /apiKey:\s*import\.meta\.env\.VITE_TOLGEE_API_KEY/
	}
};
