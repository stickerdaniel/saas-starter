import { defineConfig } from 'vitest/config';
import {
	jsdomAnimationFrameSetup,
	sharedTestSettings,
	toolingTestSettings
} from './src/vitest-settings.ts';

const SHIM_TEST = 'test-setup/jsdom-animation-frame.test.ts';

export default defineConfig({
	test: {
		reporters: sharedTestSettings.reporters,
		projects: [
			{
				test: {
					...sharedTestSettings,
					...toolingTestSettings,
					exclude: [...sharedTestSettings.exclude, SHIM_TEST]
				}
			},
			{
				test: {
					...sharedTestSettings,
					name: 'tooling-jsdom',
					environment: 'jsdom',
					include: [SHIM_TEST],
					setupFiles: [jsdomAnimationFrameSetup]
				}
			}
		]
	}
});
