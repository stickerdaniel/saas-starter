import { defineConfig } from 'vitest/config';
import { sharedTestSettings, toolingTestSettings } from '#repo/tooling/src/vitest-settings.ts';

const betterAuthWithoutTestMode = { NODE_ENV: '', TEST: 'false' };

export default defineConfig({
	test: {
		...sharedTestSettings,
		projects: [
			{
				extends: true,
				test: {
					...toolingTestSettings,
					include: ['scripts/**/*.{test,spec}.?(c|m)[jt]s?(x)']
				}
			},
			{
				extends: true,
				test: {
					name: 'backend',
					environment: 'jsdom',
					env: betterAuthWithoutTestMode,
					include: [
						'confect/**/*.test.?(c|m)[jt]s?(x)',
						'convex/**/*.{test,spec}.?(c|m)[jt]s?(x)',
						'convex-components/**/*.{test,spec}.?(c|m)[jt]s?(x)',
						'shared/**/*.{test,spec}.?(c|m)[jt]s?(x)'
					]
				}
			}
		]
	}
});
