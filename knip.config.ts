import type { KnipConfig } from 'knip';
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
			ignoreDependencies: ['postcss-value-parser'],
			ignoreBinaries: ['scripts/static-checks.ts', 'mkfifo']
		},
		'apps/web': {
			entry: web.entry,
			project: web.project,
			ignore: web.ignore,
			ignoreDependencies: web.ignoreDependencies,
			ignoreBinaries: web.ignoreBinaries,
			ignoreIssues: web.ignoreIssues
		},
		'packages/backend': {
			...PACKAGE,
			entry: [
				...BACKEND_ROOTS,
				'!convex/_generated/**',
				'!convex-components/betterAuth/_generated/**'
			],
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
		infra: {
			entry: [
				'alchemy.run.ts',
				'deploy.ts',
				'infra-revision.ts',
				'probe.ts',
				'provider-push.ts',
				'selfhost.ts',
				'sequence.ts',
				'stage-info.ts',
				'web-build.ts'
			],
			project: ['**/*.ts']
		},
		'packages/eslint-plugin': {
			...PACKAGE,
			project: ['src/**/*.{js,ts}'],
			ignoreDependencies: ['@repo/tooling']
		}
	},
	ignoreWorkspaces: ['packages/create-saas-starter'],
	ignoreExportsUsedInFile: true,
	rules: { exports: 'warn', types: 'warn' }
} satisfies KnipConfig;
