import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDefaults } from 'vitest/config';
import type { InlineConfig } from 'vitest/node';

/**
 * Vitest picks the `minimal` reporter in a coding agent's shell, which hides the console output
 * of green tests. A command that names a test file or a test case asks for that output.
 */
function reportersFor(args: readonly string[]): NonNullable<InlineConfig['reporters']> {
	const namesTests = args.some((arg) => /\.(?:test|spec)\.|^(?:-t|--testNamePattern)\b/.test(arg));
	const setsSilent = args.some((arg) => arg.startsWith('--silent'));
	const showLogs = namesTests && !setsSilent;
	return configDefaults.reporters.map((reporter) =>
		showLogs && reporter === 'minimal' ? ['minimal', { silent: false }] : reporter
	);
}

export const sharedTestSettings = Object.freeze({
	reporters: reportersFor(process.argv.slice(2)),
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
	testTimeout: 60_000,
	hookTimeout: 60_000,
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

/**
 * The client half of a remote function reads this module of Kit. Without the browser condition
 * Kit resolves the import to a module that throws `invalid import`.
 */
export function kitClientStateAlias(configUrl: string) {
	const kitRoot = dirname(createRequire(configUrl).resolve('@sveltejs/kit/package.json'));
	return {
		find: /^#app\/state\/client$/,
		replacement: join(kitRoot, 'src/runtime/app/state/client.svelte.js')
	};
}

export const toolingTestSettings = Object.freeze({
	name: 'tooling',
	environment: 'node',
	setupFiles: [fileURLToPath(new URL('./vitest-git-env.ts', import.meta.url))],
	exclude: ['src/**']
});
