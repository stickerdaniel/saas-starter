# eslint-plugin-saas-starter

ESLint rules from the [saas-starter](https://github.com/stickerdaniel/saas-starter) template for Effect, Svelte 5 runes, SvelteKit SSR and Playwright. Each rule's `meta.docs.url` links its source, whose header explains the failure it prevents.

## Install

```bash
bun add -d eslint-plugin-saas-starter
```

ESLint 10 is the only peer dependency.

## Configure

Register the plugin under any key. The template uses `local`, so its rule ids read `local/<rule>`.

```js
import saasStarter from 'eslint-plugin-saas-starter';

export default [
	{
		plugins: { local: saasStarter },
		rules: {
			'local/no-networkidle-wait': 'error',
			'local/require-svelte-module-extension': ['error', { aliases: { '$lib/': 'src/lib/' } }],
			'local/effect-no-raw-timers': [
				'error',
				{ files: ['src/lib/effect/**'], allow: ['**/*.test.ts'] }
			]
		}
	}
];
```

Add this object after the configs that parse `.ts` and `.svelte` files, such as typescript-eslint and eslint-plugin-svelte. Without them, ESLint lints only `.js`, `.mjs` and `.cjs` files.

## Options

- `require-svelte-module-extension` takes `aliases`, a map from an import prefix to the directory it resolves to. Relative specifiers are always checked.
- The `effect-*` rules take `files` and `allow`, two glob lists. A rule reports only in files that match `files` and match no `allow` glob.
- The other rules take no options.
