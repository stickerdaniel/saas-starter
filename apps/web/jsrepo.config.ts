import prettier from '@jsrepo/transform-prettier';
import { defineConfig } from 'jsrepo';

export default defineConfig({
	registries: ['@ieedan/shadcn-svelte-extras', '@sv/cnblocks'],
	paths: {
		ui: '../../packages/ui/src/components/ui',
		component: '../../packages/ui/src/components',
		lib: '../../packages/ui/src',
		util: '../../packages/ui/src/utils',
		hook: '../../packages/ui/src/hooks',
		action: '../../packages/ui/src/actions',
		hero: './src/blocks/hero',
		integration: './src/blocks/integration',
		logos: './src/blocks/logos',
		magic: './src/blocks/magic',
		pricing: './src/blocks/pricing',
		team: './src/blocks/team'
	},
	transforms: [prettier()]
});
