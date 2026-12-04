import { expect, it } from 'vitest';
import { configBundles } from './config-bundles.ts';

it('reads the Vitest config of a package as a config that Vite bundles', () => {
	const files: Readonly<Record<string, string>> = {
		'packages/backend/vitest.config.ts':
			"import { settings } from '@repo/tooling/src/vitest-settings.ts';\nimport { local } from './scripts/local.ts';\n",
		'packages/backend/scripts/local.ts': 'export const local = 1;\n',
		'packages/backend/scripts/other.ts': 'export const other = 1;\n'
	};

	const bundles = configBundles(
		Object.keys(files),
		(path) => files[path] ?? '',
		() => ({})
	);

	expect(Object.fromEntries(bundles)).toEqual({
		backend: ['packages/backend/scripts/local.ts', 'packages/backend/vitest.config.ts']
	});
});
