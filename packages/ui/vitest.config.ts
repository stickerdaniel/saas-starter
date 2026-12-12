import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import {
	jsdomAnimationFrameSetup,
	sharedTestSettings,
	svelteDomInitAlias
} from '#repo/tooling/src/vitest-settings.ts';

export default defineConfig({
	plugins: [
		svelte({ preprocess: vitePreprocess(), compilerOptions: { experimental: { async: true } } })
	],
	resolve: {
		alias: [
			{ find: /^tailwind-variants$/, replacement: 'tailwind-variants/lite' },
			svelteDomInitAlias(import.meta.url)
		]
	},
	test: {
		...sharedTestSettings,
		name: 'ui',
		environment: 'jsdom',
		setupFiles: [jsdomAnimationFrameSetup],
		include: ['src/**/*.{test,spec}.?(c|m)[jt]s?(x)']
	}
});
