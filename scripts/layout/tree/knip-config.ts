export const KNIP_CONFIG = `import type { KnipConfig } from 'knip';
import web from './apps/web/knip.config.ts';

const PACKAGE = { includeEntryExports: true } as const;
const BACKEND_ROOTS = [
	'convex/**/*.ts',
	'convex-components/betterAuth/**/*.ts',
	'confect/tables/*.ts',
	'confect/**/*.impl.ts',
	'confect/__goldens__/_generated/*.ts',
	'confect/convexTest.modules.ts',
	'shared/effect/*.ts',
	'scripts/*.ts'
];

export default {
	workspaces: {
		'.': {
			entry: [
				'*.{js,ts}',
				'scripts/*.ts',
				'scripts/english-policy/pr-metadata.ts',
				'scripts/knowledge-policy/policy.ts',
				'eslint/shadcn-policy.js'
			],
			project: ['*.{js,ts}', 'scripts/**/*.ts', 'eslint/**/*.{js,ts}'],
			ignore: ['scripts/__fixtures__/**'],
			ignoreDependencies: ['@oxlint/plugins', 'postcss-value-parser'],
			ignoreBinaries: ['scripts/static-checks.ts', 'mkfifo']
		},
		'apps/web': {
			entry: web.entry,
			project: web.project,
			ignore: web.ignore,
			ignoreDependencies: web.ignoreDependencies,
			ignoreBinaries: web.ignoreBinaries
		},
		'packages/backend': {
			...PACKAGE,
			entry: [...BACKEND_ROOTS, '!convex/_generated/**', '!convex-components/betterAuth/_generated/**'],
			ignoreIssues: Object.fromEntries(BACKEND_ROOTS.map((root) => [root, ['exports', 'types']])),
			project: ['autumn.config.ts', '{confect,convex,convex-components,shared,scripts}/**/*.ts'],
			ignore: [
				'convex/_generated/**',
				'confect/_generated/**',
				'convex-components/betterAuth/_generated/**',
				'scripts/__fixtures__/**'
			],
			ignoreDependencies: [
				'@confect/cli',
				'@confect/test',
				'@effect/platform-node-shared',
				'convex-test'
			]
		},
		'packages/ui': {
			...PACKAGE,
			project: ['src/**/*.{ts,svelte}'],
			ignore: [
				'src/components/ui/accordion/**',
				'src/components/ui/light-switch/**',
				'src/components/ui/popover/**',
				'src/components/ui/slider/**'
			]
		},
		'packages/emails': {
			entry: ['scripts/build-emails.ts', 'src/renderer.ts', 'src/templates/**/*.svelte'],
			project: ['{src,scripts}/**/*.{ts,svelte}'],
			ignore: ['src/**'],
			ignoreDependencies: ['@better-svelte-email/server']
		},
		'packages/product-config': { ...PACKAGE, project: ['src/**/*.ts'] },
		'packages/tooling': {
			...PACKAGE,
			project: ['src/**/*.ts', 'test-setup/**/*.ts'],
			ignoreBinaries: ['mkfifo']
		},
		'packages/eslint-plugin': { ...PACKAGE, project: ['src/**/*.{js,ts}'] }
	},
	ignoreWorkspaces: ['packages/create-saas-starter'],
	ignoreExportsUsedInFile: true,
	rules: { exports: 'warn', types: 'warn' }
} satisfies KnipConfig;
`;

export const KNIP_CONFIG_TEST = `import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { expect, it } from 'vitest';
import config from '../knip.config.ts';

const ROOT = join(import.meta.dirname, '..');
const workspaces: Readonly<
	Record<string, { entry?: string | readonly string[]; includeEntryExports?: boolean }>
> = config.workspaces;
const PACKAGES = [
	'packages/ui',
	'packages/product-config',
	'packages/tooling',
	'packages/eslint-plugin'
];

it.each(PACKAGES)('reads the exports map of %s as its public surface', (workspace) => {
	const section = workspaces[workspace];
	const manifest: { exports?: Record<string, string | Record<string, string>> } = JSON.parse(
		readFileSync(join(ROOT, workspace, 'package.json'), 'utf8')
	);
	const surface = Object.values(manifest.exports ?? {})
		.flatMap((target) => (typeof target === 'string' ? [target] : Object.values(target)))
		.map((file) => posix.normalize(file));
	const globs = [section?.entry ?? []].flat().filter((glob) => !glob.startsWith('!'));

	expect(section?.includeEntryExports).toBe(true);
	expect(surface.filter((file) => globs.some((glob) => posix.matchesGlob(file, glob)))).toEqual([]);
});
`;
