import { isDeepStrictEqual } from 'node:util';
import { WORKSPACES, type MoveTable } from '../../.agents/skills/upstream-sync/layout/v3.ts';
import type { ProjectFile } from './projects.ts';
import type { Edit, Replacement } from './replacements.ts';
import { readText, StaleInput, type Manifest, type Run } from './run.ts';

const DOCKERFILE = `# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa AS bun
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS tools
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
ENV HUSKY=0
COPY package.json bun.lock bunfig.toml .npmrc ./
COPY patches ./patches
# Install needs the manifest of each workspace the app builds from, not its source.
COPY apps/web/package.json ./apps/web/package.json
COPY packages/backend/package.json ./packages/backend/package.json
COPY packages/emails/package.json ./packages/emails/package.json
COPY packages/eslint-plugin/package.json ./packages/eslint-plugin/package.json
COPY packages/product-config/package.json ./packages/product-config/package.json
COPY packages/tooling/package.json ./packages/tooling/package.json
COPY packages/ui/package.json ./packages/ui/package.json
# Defer only source-dependent root hooks; preserve dependency lifecycle scripts.
RUN bun -e 'const p = await Bun.file("package.json").json(); delete p.scripts; await Bun.write("package.json", JSON.stringify(p));'

FROM tools AS dependencies
RUN bun install --frozen-lockfile

FROM tools AS production-dependencies
# A fresh install avoids retaining development packages from a previous layer.
RUN bun install --production --frozen-lockfile

FROM dependencies AS builder
COPY . .
ARG APP_BUILD_SHA
ARG PUBLIC_SITE_URL
ARG PUBLIC_CONVEX_URL
ARG PUBLIC_CONVEX_SITE_URL
ENV NODE_ADAPTER=1 APP_BUILD_SHA=$APP_BUILD_SHA PUBLIC_SITE_URL=$PUBLIC_SITE_URL PUBLIC_CONVEX_URL=$PUBLIC_CONVEX_URL PUBLIC_CONVEX_SITE_URL=$PUBLIC_CONVEX_SITE_URL
RUN test -n "$APP_BUILD_SHA" && test -n "$PUBLIC_SITE_URL" && test -n "$PUBLIC_CONVEX_URL" && test -n "$PUBLIC_CONVEX_SITE_URL"
RUN bun run postinstall
WORKDIR /app/apps/web
RUN bun run build
RUN node scripts/validate-node-runtime.ts inventory

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/apps/web/node_modules ./apps/web/node_modules
WORKDIR /app/apps/web
COPY --from=builder /app/apps/web/package.json ./package.json
COPY --from=builder /app/apps/web/build ./build
COPY --from=builder /app/apps/web/runtime-inventory.json ./runtime-inventory.json
COPY --from=builder /app/apps/web/runtime-imports.json ./runtime-imports.json
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
CMD ["node", "build"]
`;

const DOCKERIGNORE = `.git
**/node_modules
**/.env*
!apps/web/.env.schema
!packages/backend/.env-convex.schema
apps/web/.svelte-kit
apps/web/build
dist
apps/web/.convex
packages/backend/.convex
apps/web/e2e/.auth
apps/web/playwright-report
apps/web/test-results
scratch
.claude
.worktree-ready
Library
.eslintcache
apps/web/static/.well-known/e2e-config.json
`;

const KNIP_HOLDERS = [
	'package.json',
	'apps/web/package.json',
	'packages/backend/package.json',
	'packages/emails/package.json',
	'packages/eslint-plugin/package.json',
	'packages/product-config/package.json',
	'packages/tooling/package.json',
	'packages/ui/package.json'
];

export const RENOVATE_EDITS = [
	[
		'"matchFileNames": ["package.json"],',
		`"matchFileNames": [${KNIP_HOLDERS.map((path) => JSON.stringify(path)).join(', ')}],`
	]
] as const;

const APP_LOCALE_EDITS: readonly Edit[] = [
	[
		"const wranglerPath = path.join(root, 'wrangler.toml');\n",
		"const wranglerPath = path.join(root, 'wrangler.toml');\nconst CATALOGS = '@repo/product-config/src/i18n';\n"
	],
	["'../../i18n/${code}.json?url'", "'${CATALOGS}/${code}.json?url'"],
	["'../../i18n/${DEFAULT_LANGUAGE}.json'", "'${CATALOGS}/${DEFAULT_LANGUAGE}.json'"],
	[
		"import type { LanguageCode } from './languages';\\n\\nexport const FALLBACK_TRANSLATIONS",
		"import type { LanguageCode } from '${CATALOGS}/languages.ts';\\n\\nexport const FALLBACK_TRANSLATIONS"
	],
	[
		'path.join(root, `src/i18n/${code}.json`)',
		'fileURLToPath(import.meta.resolve(`${CATALOGS}/${code}.json`))'
	]
];

const CATALOG_LOCALE_EDITS: readonly Edit[] = [
	[
		"import { readdir, writeFile } from 'node:fs/promises';",
		"import { readFile, readdir, writeFile } from 'node:fs/promises';"
	],
	[
		"const root = path.resolve(import.meta.dirname, '..');\n",
		"import { renderManifest } from '@repo/tooling/src/catalog-manifest.ts';\n\nconst root = path.resolve(import.meta.dirname, '..');\n"
	],
	[
		"path.join(root, 'src/lib/i18n/static-translations.generated.ts');",
		"path.join(root, 'src/i18n/static-translations.generated.ts');\nconst manifestPath = path.join(root, 'package.json');"
	],
	["from '../../i18n/${code}.json' with", "from './${code}.json' with"],
	[
		'\tawait writeFile(translationsPath, renderStaticTranslations());\n',
		"\tawait writeFile(translationsPath, renderStaticTranslations());\n\tawait writeFile(manifestPath, renderManifest(await readFile(manifestPath, 'utf8'), localeCodes));\n"
	]
];

export const SURROUNDING_REPLACEMENTS: readonly Replacement[] = [
	{
		from: 'docker/node.Dockerfile',
		sha256: '8d1d18305d2bcf8e98c38b24e8cedc3d83a0a53fa8b7b635ad1c954b7aa2e7ce',
		content: DOCKERFILE
	},
	{
		from: 'docker/node.Dockerfile.dockerignore',
		sha256: 'c37e2bbd92f85b357d94147b2ccc32e6642f4c43c900f7919ef86c76bb47f718',
		content: DOCKERIGNORE
	},
	{
		from: 'renovate.json',
		sha256: '88a7f101b7d684a2ca340b779e51a2242fb5f160d1b736387811822e0c1084ee',
		content: RENOVATE_EDITS
	},
	{
		from: '.tolgeerc',
		sha256: '725dcbacbc29161653492de987e2bd4f5e4c8bdc7256efc8a75f7cafea94d537',
		content: { image: 'literals' }
	},
	{
		from: 'jsrepo.json',
		sha256: '74c96884b74641207a5b6a3dc6d8cffc708010870fb5148ff7c175ad384f998f',
		content: [
			[
				'"./.cursor/rules/shadcn-svelte-extras.mdc"',
				'"../../.cursor/rules/shadcn-svelte-extras.mdc"'
			],
			['"ui": "./src/lib/components/ui"', '"ui": "../../packages/ui/src/components/ui"'],
			['"utils": "./src/lib/utils"', '"utils": "../../packages/ui/src/utils"']
		]
	},
	{
		from: 'scripts/sync-locales.ts',
		sha256: '8fb15538b4eefa776083193e2cf541a3bf0ed9aa5c5b6f497a076f0a5d047f09',
		content: APP_LOCALE_EDITS
	},
	{
		from: 'scripts/sync-locale-catalogs.ts',
		sha256: 'f7c8fa1867c667d398760d7cb123d7697dd04713c3da5f726609b88be16f64f1',
		content: CATALOG_LOCALE_EDITS
	}
];

export const SURROUNDING_PROJECT_FILES: readonly ProjectFile[] = [];

interface RenovateRule {
	readonly matchFileNames?: readonly string[];
	readonly matchPackageNames?: readonly string[];
	readonly allowedVersions?: string;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const LIMIT = /^(<=|<|)(\d+\.\d+\.\d+)$/;

const parts = (version: string): number[] => {
	const match = VERSION.exec(version);
	if (!match) throw new StaleInput(`${version} is no exact version`);
	return match.slice(1).map(Number);
};

export function withinLimit(version: string, limit: string): boolean {
	const match = LIMIT.exec(limit);
	if (!match)
		throw new StaleInput(
			`The version limit ${limit} has a form scripts/layout/surroundings.ts does not read`
		);
	const [have, bound] = [parts(version), parts(match[2]!)];
	const order = have.findIndex((part, index) => part !== bound[index]);
	const sign = order === -1 ? 0 : Math.sign(have[order]! - bound[order]!);
	return match[1] === '<' ? sign < 0 : match[1] === '<=' ? sign <= 0 : sign === 0;
}

const declaredVersion = (manifest: Manifest, name: string): string | undefined =>
	(['dependencies', 'devDependencies', 'optionalDependencies'] as const)
		.map((section) => (manifest[section] as Readonly<Record<string, string>> | undefined)?.[name])
		.find((version) => version !== undefined);

export function projectedRenovate(
	flat: string,
	table: Pick<MoveTable, 'place'>,
	manifests: ReadonlyMap<string, Manifest>
): unknown {
	const config = JSON.parse(flat) as { packageRules: RenovateRule[] };
	return {
		...config,
		packageRules: config.packageRules.map((rule) => {
			if (!rule.matchFileNames) return rule;
			const matchFileNames = rule.matchPackageNames
				? [...manifests]
						.filter(([, manifest]) =>
							rule.matchPackageNames!.some((name) => {
								const version = declaredVersion(manifest, name);
								return (
									version !== undefined &&
									(rule.allowedVersions === undefined || withinLimit(version, rule.allowedVersions))
								);
							})
						)
						.map(([path]) => path)
				: rule.matchFileNames.map((path) => table.place(path)?.to ?? path);
			return { ...rule, matchFileNames: matchFileNames.sort() };
		})
	};
}

export function renovateProblems(
	flat: string,
	replaced: string,
	table: Pick<MoveTable, 'place'>,
	manifests: ReadonlyMap<string, Manifest>
): string[] {
	const expected = projectedRenovate(flat, table, manifests) as { packageRules: unknown[] };
	const actual = JSON.parse(replaced) as { packageRules?: RenovateRule[] };
	const sorted = {
		...actual,
		packageRules: (actual.packageRules ?? []).map((rule) =>
			rule.matchFileNames ? { ...rule, matchFileNames: [...rule.matchFileNames].sort() } : rule
		)
	};
	if (isDeepStrictEqual(sorted, expected)) return [];
	const rules = sorted.packageRules;
	const differing = expected.packageRules.flatMap((rule, index) =>
		isDeepStrictEqual(rules[index], rule) ? [] : [index]
	);
	return [
		`renovate.json differs from the flat file under the projection of matchFileNames${
			differing.length ? ` in packageRules ${differing.join(', ')}` : ' outside packageRules'
		}`
	];
}

export function checkRenovate(run: Run): void {
	if (!run.inputs.repositoryChecks) return;
	const manifests = new Map(
		Object.values(WORKSPACES)
			.map(({ root }) => `${root}package.json`)
			.filter((path) => run.written.has(path) || path === 'package.json')
			.map((path) => [path, JSON.parse(readText(run, path)) as Manifest] as const)
	);
	const problems = renovateProblems(
		run.flatFile('renovate.json'),
		readText(run, 'renovate.json'),
		run.table,
		manifests
	);
	if (problems.length) throw new StaleInput(problems.join('\n'));
}
