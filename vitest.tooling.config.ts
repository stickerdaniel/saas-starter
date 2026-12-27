import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, mergeConfig } from 'vitest/config';
import { legalDocument } from './apps/web/scripts/legal-document.ts';
import { sharedTestSettings, toolingTestSettings } from './packages/tooling/src/vitest-settings.ts';
import { HeavySuiteSequencer } from './scripts/heavy-suites.ts';

export default defineConfig({
	plugins: [svelte({ configFile: false }), legalDocument()],
	// Tooling tests must not depend on SvelteKit's generated tsconfig or application env.
	tsconfig: './tsconfig.tooling.json',
	// Every workspace runs its own tests; the root owns the files outside them.
	test: mergeConfig(mergeConfig(sharedTestSettings, toolingTestSettings), {
		exclude: ['apps/**', 'packages/**', 'infra/**'],
		// The checker runs the Bun build named here in place of Prettier and ESLint, so a value
		// from the caller's shell would change the commands these tests record.
		env: { BUN_LINT_BINARY: '' },
		sequence: { sequencer: HeavySuiteSequencer }
	})
});
