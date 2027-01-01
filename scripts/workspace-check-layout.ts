import { existsSync } from 'node:fs';
import path from 'node:path';
import {
	WORKSPACES,
	workspaceAt,
	type StarterWorkspace
} from '../.agents/skills/upstream-sync/layout/v3';
import type { CheckLayout, LintProject, Route, TypeProject } from './static-checks';

const EVERY_PATH: Route = { paths: [{ under: '' }] };
const CATALOGS = 'src/i18n/';
const SCRIPTS: Route = { paths: [{ under: 'scripts/', name: /\.ts$/ }] };
const ENGLISH_POLICY_BUNDLE = { file: 'scripts/english-policy/pr-metadata.bundle.mjs' };
const SKILL_TYPES = '.agents/skills/tsconfig.json';
const INFRA_PACKAGE = 'infra';
const INFRA = `${INFRA_PACKAGE}/`;
const INFRA_TYPES = `${INFRA}tsconfig.json`;
/** A project can drop the deploy stack. */
const HAS_INFRA = existsSync(path.join(import.meta.dirname, '..', INFRA, 'package.json'));
const USAGE_TEST = 'scripts/convex-usage.test.ts';
/** A project can drop the test suite. */
const HAS_USAGE_TEST = existsSync(path.join(import.meta.dirname, '..', USAGE_TEST));

const ownCheck = (
	runsIn: StarterWorkspace,
	args: readonly string[] = ['run', 'check']
): TypeProject<StarterWorkspace> => ({ runsIn, config: 'tsconfig.json', args });
const WEB_TYPES: TypeProject<StarterWorkspace> = {
	runsIn: 'web',
	config: 'tsconfig.json',
	args: ['svelte-check', '--tsconfig', './tsconfig.json', '--tsgo-experimental-api']
};
const CREATOR_TYPES = ownCheck('create-saas-starter', ['run', 'typecheck']);
const ROOT_SCRIPT_TYPES: TypeProject<StarterWorkspace> = {
	runsIn: 'root',
	config: 'scripts/tsconfig.json',
	args: ['run', 'check:scripts']
};

/** Where each check finds its files and runs in the workspace tree. */
export const WORKSPACE_CHECK_LAYOUT: CheckLayout = {
	ownerOf: workspaceAt,
	sourceShippedText: /^.+\.svg$/,
	owners: {
		web: {
			directory: WORKSPACES.web.root,
			sources: ['src/'],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'script-types': { paths: [{ file: 'scripts/tsconfig.json' }, ...SCRIPTS.paths] }
			},
			shippedText: [
				{ under: 'src/lib/content/', name: /^.+\.(?:md|txt)$/ },
				{ file: 'src/app.html' },
				{ under: 'static/', name: /^.+\.(?:txt|md|json|svg|webmanifest)$/ }
			]
		},
		backend: {
			directory: WORKSPACES.backend.root,
			sources: ['confect/', 'convex/', 'convex-components/', 'shared/'],
			routes: {
				misspell: { ...EVERY_PATH, except: [{ containing: 'convex/_generated/' }] },
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'script-types': SCRIPTS,
				convex: {
					paths: [{ under: 'convex/' }, { under: 'confect/' }, { under: 'convex-components/' }]
				}
			},
			shippedText: [{ file: 'confect/support/instructions.txt' }]
		},
		ui: {
			directory: WORKSPACES.ui.root,
			sources: ['src/'],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH
			}
		},
		emails: {
			directory: WORKSPACES.emails.root,
			sources: ['src/'],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'script-types': SCRIPTS
			}
		},
		'product-config': {
			directory: WORKSPACES['product-config'].root,
			sources: ['src/'],
			routes: {
				misspell: {
					...EVERY_PATH,
					except: [
						{ under: CATALOGS, name: /^(?!languages\.ts$|static-translations\.generated\.ts$)/ }
					]
				},
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH
			},
			shippedText: [{ under: CATALOGS, name: /^[^/]+\.json$/ }],
			localeCatalogs: CATALOGS
		},
		tooling: {
			directory: WORKSPACES.tooling.root,
			sources: ['test-setup/'],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'cli-types': { paths: [{ file: 'src/windows-job.ts' }] },
				'script-types': { paths: [{ under: 'src/', name: /\.ts$/ }] }
			}
		},
		'eslint-plugin': {
			directory: WORKSPACES['eslint-plugin'].root,
			routes: { misspell: EVERY_PATH, eslint: EVERY_PATH, 'svelte-check': EVERY_PATH }
		},
		'create-saas-starter': {
			directory: WORKSPACES['create-saas-starter'].root,
			rootScripts: [],
			ownScripts: ['typecheck', 'test', 'build', 'test:packed'],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'cli-types': {
					paths: [{ under: '', name: /(?:^|\/)(?:package\.json|bun\.lock|tsconfig\.json)$|\.ts$/ }]
				}
			}
		},
		root: {
			directory: WORKSPACES.root.root,
			routes: {
				misspell: { ...EVERY_PATH, except: [ENGLISH_POLICY_BUNDLE] },
				eslint: { ...EVERY_PATH, except: [ENGLISH_POLICY_BUNDLE] },
				'svelte-check': { ...EVERY_PATH, except: [{ under: INFRA }] },
				'infra-types': {
					paths: [
						{ under: INFRA, name: /(?:^|\/)(?:package\.json|bun\.lock|tsconfig\.json)$|\.ts$/ }
					]
				},
				'skill-types': {
					paths: [
						{ file: SKILL_TYPES },
						{ under: '.agents/skills/', name: /^[^/]+\/scripts\/.+\.ts$/ }
					]
				},
				'script-types': SCRIPTS
			}
		}
	},
	typeProjects: {
		'svelte-check': {
			web: WEB_TYPES,
			backend: ownCheck('backend', ['run', 'check:types']),
			ui: ownCheck('ui'),
			emails: ownCheck('emails'),
			'product-config': ownCheck('product-config'),
			tooling: ownCheck('tooling'),
			root: { ...ROOT_SCRIPT_TYPES, config: 'tsconfig.json' }
		},
		'cli-types': { 'create-saas-starter': CREATOR_TYPES, tooling: ownCheck('tooling') },
		'skill-types': { root: { runsIn: 'root', config: SKILL_TYPES, args: ['run', 'check:skills'] } },
		'infra-types': HAS_INFRA
			? { root: { runsIn: 'root', config: INFRA_TYPES, args: ['run', '--cwd', INFRA, 'check'] } }
			: {},
		'script-types': {
			web: { runsIn: 'web', config: 'scripts/tsconfig.json', args: ['run', 'check:scripts'] },
			backend: ownCheck('backend', ['run', 'check:types']),
			emails: ownCheck('emails'),
			tooling: ownCheck('tooling'),
			root: ROOT_SCRIPT_TYPES
		},
		convex: {
			backend: { runsIn: 'backend', config: 'tsconfig.convex.json', args: ['run', 'check:convex'] }
		}
	},
	lintProjects: Object.fromEntries([
		...(Object.keys(WORKSPACES) as StarterWorkspace[]).map((workspace) => {
			const project: LintProject<StarterWorkspace> = {
				title: `${workspace} knip`,
				runsIn: workspace,
				startedBy: [workspace],
				args: ['run', 'knip', '--no-progress'],
				...(workspace === 'create-saas-starter' && { needsCreatorPackage: true })
			};
			return [`${workspace} knip`, project] as const;
		}),
		...(HAS_INFRA
			? [
					[
						'infra knip',
						{
							title: 'infra knip',
							runsIn: 'root',
							startedBy: ['root'],
							startedUnder: INFRA,
							args: ['run', '--cwd', INFRA_PACKAGE, 'knip', '--no-progress']
						}
					] as const
				]
			: []),
		...(HAS_USAGE_TEST
			? [
					[
						'convex usage',
						{
							title: 'convex usage',
							runsIn: 'root',
							startedBy: ['web', 'backend'],
							args: ['x', 'vitest', '--config', 'vitest.tooling.config.ts', '--run', USAGE_TEST]
						}
					] as const
				]
			: [])
	]),
	tasks: {
		'svelte-kit sync': { runsIn: 'web', args: ['svelte-kit', 'sync'] },
		'build-emails': { runsIn: 'emails', args: ['scripts/build-emails.ts'] },
		'Autumn config': { runsIn: 'web', args: ['scripts/check-autumn-config.ts'] },
		'convex compat': { runsIn: 'root', args: ['scripts/convex-consumer-compat.ts'] }
	}
};
