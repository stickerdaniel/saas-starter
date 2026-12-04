import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import { sharedTestSettings, toolingTestSettings } from '#repo/tooling/src/vitest-settings.ts';

export default defineConfig({
	plugins: [
		svelte({ preprocess: vitePreprocess(), compilerOptions: { experimental: { async: true } } })
	],
	resolve: { alias: [{ find: /^tailwind-variants$/, replacement: 'tailwind-variants/lite' }] },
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
					name: 'emails',
					environment: 'jsdom',
					include: ['src/**/*.{test,spec}.?(c|m)[jt]s?(x)']
				}
			}
		]
	}
});
