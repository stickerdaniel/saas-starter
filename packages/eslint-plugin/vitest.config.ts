import { defineConfig } from 'vitest/config';
import { sharedTestSettings, toolingTestSettings } from '#repo/tooling/src/vitest-settings.ts';

export default defineConfig({
	test: { ...sharedTestSettings, ...toolingTestSettings, exclude: sharedTestSettings.exclude }
});
