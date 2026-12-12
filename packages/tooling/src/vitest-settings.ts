import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sharedTestSettings = Object.freeze({
	exclude: [
		'e2e/**',
		'**/node_modules/**',
		'dist/**',
		'.{idea,git,cache,output,temp}/**',
		'docs/**',
		'scratch/**',
		'references/**',
		// Agent worktrees and symlinked skills are copies of owned tests.
		// Discover the originals, including .agents/skills/, only once.
		'.claude/**',
		// The creator package has its own Vitest project and root command.
		'packages/create-saas-starter/test/**',
		// Repository-spawning detector tests run in their own CI job.
		'.agents/skills/upstream-report/scripts/upstream-relevance.integration.test.ts'
	],
	passWithNoTests: true,
	// Svelte's async tick() resolves on the next animation frame. Faking that
	// frame leaves the callback queued forever in jsdom, so timer tests keep
	// the real frame (installed for this runner in the app setup) and only
	// fake the timers they advance.
	fakeTimers: {
		toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as [
			'setTimeout',
			'clearTimeout',
			'setInterval',
			'clearInterval',
			'Date'
		]
	}
});

export const jsdomAnimationFrameSetup = fileURLToPath(
	new URL('../test-setup/jsdom-animation-frame.ts', import.meta.url)
);

export function svelteDomInitAlias(configUrl: string) {
	const svelteRoot = dirname(createRequire(configUrl).resolve('svelte/package.json'));
	return {
		find: /^svelte\/internal\/init-operations$/,
		replacement: join(svelteRoot, 'src/internal/init-operations.js')
	};
}

export const toolingTestSettings = Object.freeze({
	name: 'tooling',
	environment: 'node',
	setupFiles: [fileURLToPath(new URL('./vitest-git-env.ts', import.meta.url))],
	exclude: ['src/**'],
	testTimeout: 60_000,
	hookTimeout: 60_000
});
