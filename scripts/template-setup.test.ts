import { readFileSync } from 'node:fs';
import { lex } from 'svelte-streamdown';
import { describe, expect, it } from 'vitest';
import { BASE_TABLE, WORKSPACES } from '../.agents/skills/upstream-sync/layout/v3';
import {
	askUntilValid,
	DOCS_CATALOG_SOURCES,
	docsCatalogState,
	escapeMarkdownInline,
	githubSlugProperty,
	isValidGithubRepository,
	isValidWorkerSlug,
	MAINTAINER_CLI_SCRIPTS,
	parseContactEmail,
	readLegalAddress,
	referencesMaintainerCli,
	removeMaintainerCliScripts,
	readmeShowsCompletedSetup,
	SETUP_LAYOUTS,
	setupLayoutOf,
	replaceGithubSlugSource,
	replaceLegalConfigSource,
	replaceLockRootNameSource,
	replaceReadmeSource,
	replaceWorkerNameSource,
	replaceWranglerNameSource,
	serializeConfigValue,
	tsStringLiteral,
	updateLegalContentDatesSource,
	validateAddressField
} from './template-setup';

function asciiDomainOfLength(length: number): string {
	const labels: string[] = [];
	let remaining = length;
	while (remaining > 63) {
		labels.push('a'.repeat(63));
		remaining -= 64;
	}
	labels.push('a'.repeat(remaining));
	return labels.join('.');
}

describe('template setup layouts', () => {
	it('names the version 3 paths where the move table places the version 2 paths', () => {
		const [flat, workspace] = [SETUP_LAYOUTS[2], SETUP_LAYOUTS[3]];
		const place = (path: string) =>
			BASE_TABLE.place(path)?.to ?? BASE_TABLE.place(`${path}/`)?.to?.slice(0, -1);
		const placed = (paths: Record<string, string>) =>
			Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, place(path)]));

		expect(placed(flat.files)).toEqual(workspace.files);
		expect(placed(flat.guidance)).toEqual(workspace.guidance);
		const { rootTests, ...creator } = flat.creator;
		expect({ ...placed(creator), rootTests: rootTests.map(place) }).toEqual(workspace.creator);
		expect(workspace.tree).toEqual({
			layout: 'workspace',
			workspaces: Object.values(WORKSPACES).flatMap(({ root }) => (root ? [root] : []))
		});
	});

	it('names the Worker of version 4 in the stack product config and keeps the rest of version 3', () => {
		const { worker, ...files } = SETUP_LAYOUTS[4].files;
		const { worker: wrangler, ...workspaceFiles } = SETUP_LAYOUTS[3].files;

		expect([wrangler, worker]).toEqual(['apps/web/wrangler.toml', 'infra/product.ts']);
		expect(files).toEqual(workspaceFiles);
		expect(setupLayoutOf({ templateSetupVersion: 4 })).toBe(SETUP_LAYOUTS[4]);
		expect(setupLayoutOf({ templateSetupVersion: 3 })).toBe(SETUP_LAYOUTS[3]);
	});

	it.each([5, '4', undefined])('refuses a manifest with templateSetupVersion %j', (version) => {
		expect(() => setupLayoutOf({ templateSetupVersion: version })).toThrow(
			`package.json declares templateSetupVersion ${JSON.stringify(version)}, and this setup reads only 2, 3, 4`
		);
	});

	it('admits the two workspace patterns in version 4 and refuses the creator in either form', () => {
		const manifest = {
			scripts: { postinstall: 'bun run build', test: 'bun run test:unit' },
			workspaces: ['apps/*', 'packages/*']
		};
		const workspace = SETUP_LAYOUTS[4];

		expect(removeMaintainerCliScripts(manifest, workspace)).toMatchObject({
			workspaces: ['apps/*', 'packages/*']
		});
		expect(() => removeMaintainerCliScripts(manifest, SETUP_LAYOUTS[2])).toThrow(
			/workspace "apps\/\*" must match/
		);
		for (const pattern of [
			'packages/create-saas-starter',
			'packages/create-saas-starter/*',
			'packages/**'
		]) {
			expect(() =>
				removeMaintainerCliScripts({ ...manifest, workspaces: [pattern] }, workspace)
			).toThrow(/Invalid package.json: workspace/);
		}
	});
});

describe('template setup docs catalog', () => {
	const { on, off } = DOCS_CATALOG_SOURCES;

	it('reads the two catalogs it writes as on and off', () => {
		expect(docsCatalogState(on)).toBe('on');
		expect(docsCatalogState(off)).toBe('off');
	});

	it.each([
		['a source repository', on.replace('\tpages', "\tsourceRepository: 'acme/docs',\n\tpages")],
		['a page list of its own', on.replace('STARTER_PAGES\n', 'STARTER_PAGES.slice(0, 3)\n')],
		['CRLF line ends', off.replaceAll('\n', '\r\n')],
		['no content', '']
	])('reads a catalog with %s as custom', (_, source) => {
		expect(docsCatalogState(source)).toBe('custom');
	});
});

describe('template setup maintainer manifest', () => {
	const postinstall =
		'bun run install:cli && bun run generate:content && bun svelte-kit sync && varlock codegen && varlock codegen --path .env-convex.schema && bun run build:emails';
	const test =
		'bun run test:e2e && bun run test:unit && bun run test:cli && bun run test:upstream-report';
	const scripts = {
		'install:cli': 'bun install --cwd packages/create-saas-starter --frozen-lockfile',
		'check:cli': 'bun run --cwd packages/create-saas-starter typecheck',
		'test:cli': 'bun run --cwd packages/create-saas-starter test',
		'build:cli': 'bun run --cwd packages/create-saas-starter build',
		'test:cli:packed': 'bun run --cwd packages/create-saas-starter test:packed',
		postinstall,
		test,
		setup: 'bun scripts/template-setup.ts'
	};
	const manifest = { name: 'original', templateSetupVersion: 1, scripts };
	const flat = SETUP_LAYOUTS[2];

	it('keeps unrelated data and produces exact project chains without mutating input', () => {
		const result = removeMaintainerCliScripts(manifest, flat);
		expect(result).not.toBe(manifest);
		expect(result).toMatchObject({ name: 'original', templateSetupVersion: 1 });
		const next = result.scripts as Record<string, string>;
		expect(next.postinstall).toBe(
			'bun run generate:content && bun svelte-kit sync && varlock codegen && varlock codegen --path .env-convex.schema && bun run build:emails'
		);
		expect(next.test).toBe('bun run test:e2e && bun run test:unit && bun run test:upstream-report');
		expect(next.setup).toBe('bun scripts/template-setup.ts');
		expect(Object.keys(next)).toEqual(['postinstall', 'test', 'setup']);
		expect(manifest.scripts).toEqual(scripts);
		expect(removeMaintainerCliScripts(result, flat)).toEqual(result);
		expect(
			removeMaintainerCliScripts(
				{ ...result, scripts: { ...next, custom: 'bun run custom' } },
				flat
			)
		).toMatchObject({ scripts: { custom: 'bun run custom' } });
	});

	it('keeps a workspace outside the creator package', () => {
		const workspaces = ['packages/eslint-plugin'];
		expect(removeMaintainerCliScripts({ ...manifest, workspaces }, flat)).toMatchObject({
			workspaces
		});
	});

	it.each([
		{
			label: 'missing script',
			mutate: (value: Record<string, unknown>) => {
				delete (value.scripts as Record<string, unknown>)['test:cli'];
			}
		},
		{
			label: 'moved install',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).postinstall =
					'bun run generate:content && bun run install:cli';
			}
		},
		{
			label: 'duplicate test',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).test = `${test} && bun run test:cli`;
			}
		},
		{
			label: 'other reference',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).custom = 'bun run check:cli';
			}
		},
		{
			label: 'double-quoted extra invocation',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).test = `${test} && bun run "test:cli"`;
			}
		},
		{
			label: 'single-quoted wrapper',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).wrapper = "bun run 'test:cli'";
			}
		},
		{
			label: 'shorthand invocation',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).test = `${test} && bun test:cli`;
			}
		},
		{
			label: 'shorthand install',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).wrapper = 'bun install:cli';
			}
		},
		...['bun run test:"cli"', 'bun run "test":cli', 'bun run test\\:cli'].map((command) => ({
			label: `split or escaped operand ${command}`,
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).wrapper = command;
			}
		})),
		{
			label: 'Windows creator path',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).wrapper = 'cd .\\packages\\create-saas-starter';
			}
		},
		{
			label: 'creator path segment',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).wrapper = 'cd ./packages/create-saas-starter/';
			}
		},
		...[
			'packages/*',
			'packages/create-saas-starter',
			'packages/create-saas-starter/test',
			'./packages/create-saas-starter',
			'packages/../packages/create-saas-starter',
			42
		].map((workspace) => ({
			label: `workspace ${String(workspace)}`,
			mutate: (value: Record<string, unknown>) => {
				value.workspaces = ['packages/eslint-plugin', workspace];
			}
		})),
		{
			label: 'workspace object',
			mutate: (value: Record<string, unknown>) => {
				value.workspaces = { packages: ['packages/eslint-plugin'] };
			}
		},
		{
			label: 'malformed script',
			mutate: (value: Record<string, unknown>) => {
				(value.scripts as Record<string, unknown>).postinstall = 42;
			}
		}
	])('rejects $label drift', ({ mutate }) => {
		const input = structuredClone(manifest) as Record<string, unknown>;
		mutate(input);
		expect(() => removeMaintainerCliScripts(input, flat)).toThrow(/Invalid package.json/);
	});

	it.each([
		{ 'test:cli:app': 'echo app', custom: 'bun run test:cli:app' },
		{ 'test:cli-app': 'echo app', custom: 'bun test:cli-app' },
		{ custom: 'bun run --cwd packages/create-saas-starter-docs build' },
		{ custom: 'bun run --cwd packages/create-saas-starter+docs build' },
		{ custom: 'curl https://example.invalid/?label=test:cli' },
		{ custom: 'FOO=test:cli bun scripts/app-task.ts' },
		{ custom: 'echo test:cli' },
		{ custom: 'printf test:cli && bun run build' }
	])('preserves distinct custom names in a clean project: %o', (custom) => {
		const clean = removeMaintainerCliScripts(manifest, flat);
		const input = { ...clean, scripts: { ...(clean.scripts as object), ...custom } };
		const result = removeMaintainerCliScripts(input, flat);
		expect(result.scripts).toEqual(input.scripts);
		expect(removeMaintainerCliScripts(result, flat)).toEqual(result);
	});

	it('recognizes every owned script name as a complete token', () => {
		for (const name of MAINTAINER_CLI_SCRIPTS) {
			const [head, ...tail] = name.split(':');
			const rest = tail.join(':');
			for (const command of [
				`bun run ${name}`,
				`bun run "${name}"`,
				`bun ${name} --flag`,
				`bun run ${head}:"${rest}"`,
				`bun run "${head}":${rest}`,
				`bun run ${head}\\:${rest}`,
				`FOO=1 bun run --silent ${name}`
			]) {
				expect(referencesMaintainerCli(command), command).toBe(true);
			}
			for (const command of [
				`bun run ${name}:app`,
				`bun run ${name}-app`,
				`bun run x${name}`,
				`FOO=${name} bun scripts/app-task.ts`,
				`curl https://example.invalid/?label=${name}`
			]) {
				expect(referencesMaintainerCli(command), command).toBe(false);
			}
		}
	});

	/** The script-name rule before printed labels were exempt; every other form must stay detected. */
	function referencedBeforeLabelExemption(command: string): boolean {
		const unquoted = command.replace(/\\([\s\S])/g, '$1').replace(/["'`]/g, '');
		return /(?<![^\s;&|()<>])(?:install:cli|check:cli|test:cli|build:cli|test:cli:packed)(?![^\s;&|()<>=])/.test(
			unquoted
		);
	}

	it.each([
		'node --run test:cli',
		'$(which bun) run test:cli',
		'$(command -v bun) run test:cli',
		'cmd /c .\\node_modules\\.bin\\run-p.cmd test:cli',
		'cmd /c "node --run test:cli"',
		'./node_modules/.bin/run-p test:cli',
		'npm-run-all --parallel test:cli lint',
		'npx npm-run-all test:cli',
		'turbo run test:cli',
		'bunx test:cli',
		'deno task test:cli',
		'nx run test:cli',
		'concurrently test:cli',
		'concurrently "node --run test:cli"',
		'yarn workspace app test:cli',
		'env FOO=1 bun run test:cli',
		'echo x && bun run test:cli',
		'echo x || bun run test:cli',
		'echo x; bun run test:cli',
		'echo x\nbun run test:cli',
		'echo x | bun run test:cli',
		'(echo x) && bun run test:cli',
		'echo test:cli | xargs bun run',
		'echo test:cli > task && xargs bun run < task',
		'bun run $(echo test:cli)',
		'bun run `echo test:cli`'
	])('keeps the earlier detection of %j', (command) => {
		expect(referencedBeforeLabelExemption(command)).toBe(true);
		expect(referencesMaintainerCli(command)).toBe(true);
	});

	it.each([
		'echo test:cli',
		'printf test:cli',
		'printf "%s\\n" "test:cli"',
		'builtin echo test:cli',
		'command printf test:cli',
		'echo test:cli && bun run build',
		'bun run build && echo test:cli',
		'bun run build; echo "test":cli',
		'(echo test:cli)'
	])('exempts the printed label in %j', (command) => {
		expect(referencedBeforeLabelExemption(command)).toBe(true);
		expect(referencesMaintainerCli(command)).toBe(false);
	});

	it('recognizes a filter that names the creator workspace', () => {
		for (const command of [
			'bun run --filter create-saas-starter build',
			'bun run --filter=create-saas-starter build',
			'bun run --filter create-saas-"starter" build',
			"bun --filter 'create-saas-starter' test",
			'bun run --filter create-saas\\-starter build',
			'bun run -F create-saas-starter build',
			'bun run build && bun run --filter create-saas-starter test',
			'echo --filter create-saas-starter | sh',
			'echo --filter create-saas-starter > args',
			'bun run $(echo --filter create-saas-starter) build'
		]) {
			expect(referencesMaintainerCli(command), command).toBe(true);
		}
		for (const command of [
			'echo --filter create-saas-starter',
			'printf "%s" --filter=create-saas-starter',
			'bun run --filter create-saas-starter-docs build',
			'bun run --filter app build',
			'FOO=--filter=create-saas-starter bun scripts/app-task.ts'
		]) {
			expect(referencesMaintainerCli(command), command).toBe(false);
		}
	});

	it('recognizes the creator directory only as a complete path component', () => {
		for (const command of [
			'cd packages/create-saas-starter',
			'cd ./packages/create-saas-starter',
			'cd .\\packages\\create-saas-starter',
			'bun --cwd packages/create-saas-starter/src test',
			'cd "packages/create-saas-starter"&& bun test',
			'bun run --cwd packages/"create-saas-starter" build',
			'bun run --cwd packages/create-saas-"starter" build',
			'cd ".\\packages"\\create-saas-starter'
		]) {
			expect(referencesMaintainerCli(command), command).toBe(true);
		}
		for (const command of [
			'cd packages/create-saas-starter-docs',
			'cd packages/create-saas-starter+docs',
			'cd packages/create-saas-starter.docs',
			'cd packages/create-saas-"starter-docs"',
			'cd x"packages/create-saas-starter"'
		]) {
			expect(referencesMaintainerCli(command), command).toBe(false);
		}
	});
});

describe('template setup repository configuration', () => {
	it.each([
		'owner/repo',
		'owner-name/repo.name',
		'Owner123/repo_name',
		`owner/${'r'.repeat(100)}`,
		'owner/com0',
		'owner/com10',
		'owner/lpt0',
		'owner/lpt10',
		'owner/console'
	])('accepts %s', (value) => {
		expect(isValidGithubRepository(value)).toBe(true);
	});

	it.each([
		'owner',
		'owner/repo/extra',
		'owner/repo"; console.log(1)',
		'owner name/repo',
		'owner-/repo',
		'owner--name/repo',
		'owner/repository.git',
		'owner/project.',
		`${'a'.repeat(40)}/repo`,
		`owner/${'r'.repeat(101)}`,
		'/repo',
		'owner/.',
		'owner/..',
		...[
			'con',
			'prn',
			'aux',
			'nul',
			...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
			...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`)
		].flatMap((basename) => [`owner/${basename}`, `owner/${basename.toUpperCase()}.project`])
	])('rejects unsafe repository value %s', (value) => {
		expect(isValidGithubRepository(value)).toBe(false);
		expect(() => githubSlugProperty(value)).toThrow(/Invalid GitHub repository/);
	});

	it('updates the central slug and is idempotent', () => {
		const source = "export const SITE_CONFIG = {\n\tgithubSlug: 'old-owner/old-repo'\n};\n";
		const first = replaceGithubSlugSource(source, 'new-owner/new-repo');
		const second = replaceGithubSlugSource(first, 'new-owner/new-repo');

		expect(first).toContain("githubSlug: 'new-owner/new-repo'");
		expect(second).toBe(first);
	});

	it('fails when the configuration shape has drifted', () => {
		expect(() => replaceGithubSlugSource('export const SITE_CONFIG = {};', 'owner/repo')).toThrow(
			/Could not find githubSlug/
		);
	});

	it('replaces only the direct property in the SITE_CONFIG initializer', () => {
		const source = `// githubSlug: 'comment/line'
export interface SiteConfig {
	/** Example: githubSlug: 'comment/doc' */
	githubSlug: \`${'${string}/${string}'}\`;
}

const example = "githubSlug: 'string/example'";
export const SITE_CONFIG = {
	/*
	 * githubSlug: 'comment/block'
	 */
	githubSlug: 'old-owner/old-repo', // githubSlug: 'comment/trailing'
	structuredData: {}
};
`;

		const updated = replaceGithubSlugSource(source, 'new-owner/new-repo');
		expect(updated).toContain(
			"githubSlug: 'new-owner/new-repo', // githubSlug: 'comment/trailing'"
		);
		expect(updated).toContain("githubSlug: 'comment/block'");
		expect(updated).toContain("githubSlug: 'string/example'");
	});

	it('fails for duplicate or unsupported direct githubSlug properties', () => {
		expect(() =>
			replaceGithubSlugSource(
				"export const SITE_CONFIG = { githubSlug: 'owner/one', githubSlug: 'owner/two' };",
				'new-owner/new-repo'
			)
		).toThrow(/Expected exactly one direct githubSlug property/);
		expect(() =>
			replaceGithubSlugSource(
				'export const SITE_CONFIG = { githubSlug: repository };',
				'new-owner/new-repo'
			)
		).toThrow(/direct string literal/);
	});
});

describe('template setup worker slug', () => {
	it('accepts the 63-character boundary', () => {
		expect(isValidWorkerSlug('n'.repeat(63))).toBe(true);
	});

	it.each(['-northwind', 'northwind-', 'n'.repeat(64)])('rejects %s', (value) => {
		expect(isValidWorkerSlug(value)).toBe(false);
	});
});

describe('template setup legal dates', () => {
	const source = `export const LEGAL_CONTENT_DATES = {
	privacy: '2026-03-18',
	terms: '2026-03-18',
	impressum: '2026-03-21'
} as const;
`;

	it('dates every legal page after an identity change and keeps the bytes otherwise', () => {
		expect(updateLegalContentDatesSource(source, '2026-08-24', true)).toBe(
			source
				.replace("privacy: '2026-03-18'", "privacy: '2026-08-24'")
				.replace("terms: '2026-03-18'", "terms: '2026-08-24'")
				.replace("impressum: '2026-03-21'", "impressum: '2026-08-24'")
		);
		expect(updateLegalContentDatesSource(source, '2026-08-24', false)).toBe(source);
		expect(() => updateLegalContentDatesSource(source, '2026-02-30', true)).toThrow(
			'Invalid legal content date: 2026-02-30'
		);
	});
});

describe('template setup string literals', () => {
	// These expectations compare source text. The integration test imports it to verify semantics.
	it.each([
		{ value: 'Plain Name', literal: "'Plain Name'" },
		// Prettier prefers single quotes unless another choice avoids escapes.
		{ value: "O'Connor Software", literal: '"O\'Connor Software"' },
		{ value: 'The "Blue Door" GmbH', literal: '\'The "Blue Door" GmbH\'' },
		{ value: 'Anne\\Marie Weber', literal: "'Anne\\\\Marie Weber'" },
		{ value: 'Hauptstrasse 5\n12345 Berlin', literal: "'Hauptstrasse 5\\n12345 Berlin'" },
		{ value: 'Tab\there', literal: "'Tab\\there'" },
		{
			value: "Ampersand $& Backref $1 Tick $` Quote $' Co",
			literal: '"Ampersand $& Backref $1 Tick $` Quote $\' Co"'
		},
		{ value: 'Mixed \\ and " and \'', literal: "'Mixed \\\\ and \" and \\''" }
	])('emits $literal for $value', ({ value, literal }) => {
		expect(tsStringLiteral(value)).toBe(literal);
	});
});

describe('template setup config serialization', () => {
	it('emits tab-indented TypeScript and keeps additional keys', () => {
		expect(
			serializeConfigValue({ brandName: 'Acme', email: { user: 'a' }, forkKey: 'kept' }, '')
		).toBe("{\n\tbrandName: 'Acme',\n\temail: {\n\t\tuser: 'a'\n\t},\n\tforkKey: 'kept'\n}");
	});

	it.each([
		['array', [1, 2]],
		['date', new Date('2026-09-06T00:00:00Z')],
		['map', new Map([['key', 'value']])],
		['set', new Set(['value'])],
		['regular expression', /value/],
		['class instance', new (class UnsupportedConfigValue {})()],
		['null-prototype object', Object.assign(Object.create(null), { key: 'value' })],
		['own __proto__ property', JSON.parse('{"__proto__":"value"}')]
	])('rejects an unsupported %s instead of losing data', (_label, value) => {
		expect(() => serializeConfigValue({ value }, '')).toThrow(/Unsupported LEGAL_CONFIG/);
	});

	it('keeps supported primitive values in ordinary data objects', () => {
		expect(serializeConfigValue({ text: 'value', count: 2, enabled: false }, '')).toBe(
			"{\n\ttext: 'value',\n\tcount: 2,\n\tenabled: false\n}"
		);
	});

	const source = `export const LEGAL_CONFIG = {
	brandName: 'SaaS Starter',
	email: {
		user: 'daniel'
	}
} as const;

export function helper(): string {
	return LEGAL_CONFIG.brandName;
}
`;

	it('replaces only the export block and preserves the helpers', () => {
		const updated = replaceLegalConfigSource(source, {
			brandName: "O'Connor & Co",
			email: { user: 'kontakt' }
		});

		expect(updated).toContain('brandName: "O\'Connor & Co"');
		expect(updated).toContain('export function helper(): string {');
		expect(updated).not.toContain("brandName: 'SaaS Starter'");
	});

	it('fails before writes when the export block is missing or ambiguous', () => {
		expect(() => replaceLegalConfigSource('export const OTHER = {};', { a: 'b' })).toThrow(
			/found 0/
		);
		expect(() => replaceLegalConfigSource(source + source, { a: 'b' })).toThrow(/found 2/);
	});

	it.each([
		{
			label: 'plain template text',
			decoy: "const decoy = `export const LEGAL_CONFIG = { brandName: 'Decoy' } as const;`;\n"
		},
		{
			label: 'template interpolation',
			decoy:
				'const decoy = `before ${"export const LEGAL_CONFIG = { brandName: \'Decoy\' } as const;"} after`;\n'
		},
		{
			label: 'nested template interpolation',
			decoy:
				"const decoy = `before ${`nested export const LEGAL_CONFIG = { brandName: 'Decoy' } as const;`} after`;\n"
		},
		{
			label: 'escaped template delimiter',
			decoy:
				"const decoy = `before \\` export const LEGAL_CONFIG = { brandName: 'Decoy' } as const; after`;\n"
		},
		{
			label: 'comments and braces in interpolation',
			decoy:
				"const decoy = `before ${{ value: '} /* export const LEGAL_CONFIG = { */' /* } */ }} after`;\n"
		},
		{
			label: 'block comment',
			decoy: "/*\nexport const LEGAL_CONFIG = { brandName: 'Decoy' } as const;\n*/\n"
		}
	])('ignores a LEGAL_CONFIG decoy in $label', ({ decoy }) => {
		const updated = replaceLegalConfigSource(decoy + source, { brandName: 'Updated' });

		expect(updated.startsWith(decoy)).toBe(true);
		expect(updated).toContain("brandName: 'Updated'");
	});

	it('fails closed for an unterminated template', () => {
		expect(() =>
			replaceLegalConfigSource("const decoy = `unterminated ${'${'}{ value: 1 }}\\n" + source, {
				brandName: 'Updated'
			})
		).toThrow(/unterminated|unsupported/i);
	});

	it.each([
		"const currentConfig = { brandName: 'Old' } as const;\nexport const LEGAL_CONFIG = currentConfig;\n",
		"const LEGAL_CONFIG = { brandName: 'Old' } as const;\nexport { LEGAL_CONFIG };\n",
		"export const LEGAL_CONFIG = { brandName: 'Old' } satisfies Record<string, unknown>;\n"
	])('rejects an indirect, aliased, or unsupported initializer', (unsupported) => {
		expect(() => replaceLegalConfigSource(unsupported, { brandName: 'Updated' })).toThrow(
			/LEGAL_CONFIG/
		);
	});

	it('rejects two real top-level exports despite template decoys', () => {
		const decoy = 'const text = `export const LEGAL_CONFIG = { decoy: true } as const;`;\n';
		expect(() =>
			replaceLegalConfigSource(decoy + source + source, { brandName: 'Updated' })
		).toThrow(/found 2/);
	});
});

describe('template setup README', () => {
	const source = `# Ship SaaS faster

[![Badge](https://github.com/old-owner/old-repo/actions/badge.svg)](https://github.com/old-owner/old-repo/actions)

> [Live demo!](https://demo.example) The public demo covers the user-facing features.

## Quick Start

<!-- template-only -->

\`\`\`bash
bun create saas-starter@latest my-app
cd my-app && bun run dev
\`\`\`

<!-- /template-only -->

Unrelated prose stays.
`;
	const generatedBlock =
		'```bash\ngit clone https://github.com/northwind/northwind-labs.git\ncd ./northwind-labs\nbun install\nbun run dev\n```';

	const options = {
		brand: 'Northwind Labs',
		repository: 'northwind/northwind-labs',
		oldGithubUrl: 'https://github.com/old-owner/old-repo',
		githubUrl: 'https://github.com/northwind/northwind-labs'
	};

	it('brands the heading, drops the demo, and writes the project clone block', () => {
		const updated = replaceReadmeSource(source, options);

		expect(updated.split('\n')[0]).toBe('# Northwind Labs');
		expect(updated).not.toContain('Live demo!');
		expect(updated).toContain(`## Quick Start\n\n${generatedBlock}\n\nUnrelated prose stays.`);
		expect(updated).not.toContain('create saas-starter');
		expect(updated).not.toContain('template-only');
		expect(updated).toContain('Unrelated prose stays.');
		expect(updated).toContain('https://github.com/northwind/northwind-labs/actions');
	});

	it('removes only the live demo paragraph outside foreign fences', () => {
		const foreignFence =
			'```markdown\n> [Live demo!](https://vendor.example) Keep this example byte-identical.\n\n```\n\n';
		const withForeignFence = source.replace(
			'> [Live demo!](https://demo.example) The public demo covers the user-facing features.\n\n',
			foreignFence +
				'> [Live demo!](https://demo.example) The public demo covers the user-facing features.\n\n'
		);
		const updated = replaceReadmeSource(withForeignFence, options);

		expect(updated).toContain(foreignFence);
		expect(updated.match(/Live demo!/g)).toHaveLength(1);
		expect(updated).not.toContain('https://demo.example');
	});

	it('fails closed when multiple live demo paragraphs exist outside fences', () => {
		const duplicate = source.replace(
			'## Quick Start',
			'> [Live demo!](https://another.example) Another template demo.\n\n## Quick Start'
		);

		expect(() => replaceReadmeSource(duplicate, options)).toThrow(/live demo.*found 2/i);
	});

	it('removes template-only regions outside foreign fences', () => {
		const region = '<!-- template-only -->\n\nTemplate pitch.\n\n<!-- /template-only -->\n\n';
		const foreignFence = '```markdown\n<!-- template-only -->\nKeep this example.\n```\n\n';
		const withRegion = source
			.replace('> [Live demo!]', `${region}> [Live demo!]`)
			.replace('Unrelated prose stays.', `${foreignFence}Unrelated prose stays.`);
		const updated = replaceReadmeSource(withRegion, options);

		expect(updated).not.toContain('Template pitch.');
		expect(updated).not.toContain('bun create saas-starter');
		expect(updated).toContain(`## Quick Start\n\n${generatedBlock}`);
		expect(updated).toContain(foreignFence);
		expect(replaceReadmeSource(withRegion.replace(/\n/g, '\r\n'), options)).toBe(
			updated.replace(/\n/g, '\r\n')
		);
	});

	it.each([
		['an unterminated region', '<!-- template-only -->\n\n'],
		['a stray closing marker', '<!-- /template-only -->\n\n'],
		[
			'a nested region',
			'<!-- template-only -->\n\n<!-- template-only -->\n\n<!-- /template-only -->\n\n'
		]
	])('fails closed for %s', (_label, markers) => {
		const invalid = source.replace('## Quick Start', `${markers}## Quick Start`);
		expect(() => replaceReadmeSource(invalid, options)).toThrow(/template-only/);
	});

	it('is idempotent and follows a later repository rename', () => {
		const once = replaceReadmeSource(source, options);
		expect(replaceReadmeSource(once, options)).toBe(once);

		const renamed = replaceReadmeSource(once, {
			brand: 'Northwind Labs',
			repository: 'northwind/northwind-cloud',
			oldGithubUrl: options.githubUrl,
			githubUrl: 'https://github.com/northwind/northwind-cloud'
		});
		expect(renamed).toContain(
			'git clone https://github.com/northwind/northwind-cloud.git\ncd ./northwind-cloud'
		);
		expect(renamed).not.toContain('northwind-labs');
	});

	it.each([
		{
			oldRepository: 'owner/app',
			repository: 'owner/app-cloud',
			relatedRepository: 'owner/app-tools'
		},
		{
			oldRepository: 'owner/app-tools',
			repository: 'owner/app',
			relatedRepository: 'owner/app-tools-extra'
		}
	])(
		'rewrites exact $oldRepository links without changing $relatedRepository',
		({ oldRepository, repository, relatedRepository }) => {
			const oldGithubUrl = `https://github.com/${oldRepository}`;
			const githubUrl = `https://github.com/${repository}`;
			const linkedSource = source
				.replaceAll(options.oldGithubUrl, oldGithubUrl)
				.replace(
					'Unrelated prose stays.',
					`${oldGithubUrl}\n${oldGithubUrl}/actions\n${oldGithubUrl}?tab=readme\n${oldGithubUrl}#readme\n${oldGithubUrl}.git\nhttps://github.com/${relatedRepository}`
				);
			const updated = replaceReadmeSource(linkedSource, {
				brand: 'Northwind Labs',
				repository,
				oldGithubUrl,
				githubUrl
			});

			expect(updated).toContain(`${githubUrl}\n`);
			expect(updated).toContain(`${githubUrl}/actions`);
			expect(updated).toContain(`${githubUrl}?tab=readme`);
			expect(updated).toContain(`${githubUrl}#readme`);
			expect(updated).toContain(`${githubUrl}.git`);
			expect(updated).toContain(`https://github.com/${relatedRepository}`);
		}
	);

	it('escapes a brand that would otherwise render as Markdown', () => {
		expect(escapeMarkdownInline('A *bold* [link]')).toBe('A \\*bold\\* \\[link\\]');
		expect(replaceReadmeSource(source, { ...options, brand: '*Star* Co' }).split('\n')[0]).toBe(
			'# \\*Star\\* Co'
		);
	});

	it('keeps a strikethrough-looking brand literal in the rendered heading', () => {
		const heading = replaceReadmeSource(source, { ...options, brand: '~~Northwind~~' }).split(
			'\n'
		)[0]!;
		const [token] = lex(heading);

		expect(heading).toBe('# \\~\\~Northwind\\~\\~');
		expect(token).toMatchObject({
			type: 'heading',
			tokens: [
				{ type: 'escape', text: '~' },
				{ type: 'escape', text: '~' },
				{ type: 'text', text: 'Northwind' },
				{ type: 'escape', text: '~' },
				{ type: 'escape', text: '~' }
			]
		});
		expect(token).not.toMatchObject({
			tokens: expect.arrayContaining([expect.objectContaining({ type: 'del' })])
		});
	});

	// Without escaping, entities decode and closing ATX markers disappear from rendered text.
	it.each([
		{ brand: 'Research &copy; Labs', heading: '# Research \\&copy; Labs' },
		{ brand: 'Project ###', heading: '# Project \\#\\#\\#' },
		{ brand: 'A & B GmbH', heading: '# A \\& B GmbH' }
	])('keeps $brand literal in the heading', ({ brand, heading }) => {
		expect(replaceReadmeSource(source, { ...options, brand }).split('\n')[0]).toBe(heading);
	});

	it('keeps CRLF line endings in the rewritten clone block', () => {
		const crlf = source.replace(/\n/g, '\r\n');
		const updated = replaceReadmeSource(crlf, options);

		expect(updated).toContain(
			'git clone https://github.com/northwind/northwind-labs.git\r\ncd ./northwind-labs\r\n'
		);
		expect(updated).not.toContain('Live demo!');
		expect(updated).not.toMatch(/[^\r]\n/);
	});

	it('fails before writes when an anchor is missing or ambiguous', () => {
		expect(() => replaceReadmeSource('no heading here\n', options)).toThrow(/Quick Start|heading/);
		expect(() => replaceReadmeSource('# Title\n\nprose\n', options)).toThrow(
			/Quick Start|candidate/
		);
		expect(() => replaceReadmeSource(source + source, options)).toThrow(/Quick Start|candidate/);
	});

	it('rewrites only the installation candidate in the real Quick Start section', () => {
		const foreign = `## Vendor Example

\`\`\`bash
git clone https://github.com/old-owner/old-repo.git
cd old-repo
bun install
bun run dev
\`\`\`
`;
		const updated = replaceReadmeSource(`${source}\n${foreign}`, options);

		expect(updated.endsWith(foreign)).toBe(true);
		expect(updated).toContain(
			'git clone https://github.com/northwind/northwind-labs.git\ncd ./northwind-labs'
		);
	});

	it('writes the clone block below the Quick Start heading when the section has no template block', () => {
		const withoutBlock = source.replace(
			/<!-- template-only -->[\s\S]*<!-- \/template-only -->\n\n/,
			''
		);
		const foreign = `
## Vendor Example

\`\`\`bash
git clone https://github.com/example/vendor.git
cd vendor
bun install
bun run dev
\`\`\`
`;
		const updated = replaceReadmeSource(withoutBlock + foreign, options);

		expect(updated).toContain(`## Quick Start\n\n${generatedBlock}\n\nUnrelated prose stays.`);
		expect(updated.endsWith(foreign)).toBe(true);
		expect(replaceReadmeSource(updated, options)).toBe(updated);
	});

	it.each([
		['no Quick Start H2', source.replace('## Quick Start', '## Getting Started')],
		['two Quick Start H2s', `${source}\n## Quick Start\n\nText only.\n`],
		[
			'a Quick Start heading only inside a fence',
			source.replace('## Quick Start', '## Getting Started') + '\n```text\n## Quick Start\n```\n'
		]
	])('fails closed with $0', (_label, invalid) => {
		expect(() => replaceReadmeSource(invalid, options)).toThrow(/Quick Start/);
	});

	it('ignores apparent headings inside fences when finding the section end', () => {
		const fencedHeading = source.replace(
			'## Quick Start\n\n',
			'## Quick Start\n\n```text\n## Not A Real Section\n```\n\n'
		);
		expect(replaceReadmeSource(fencedHeading, options)).toContain(
			`\`\`\`text\n## Not A Real Section\n\`\`\`\n\n${generatedBlock}`
		);
	});

	it('rejects multiple clone blocks in Quick Start', () => {
		const clone = (name: string) =>
			`\`\`\`bash\ngit clone https://github.com/another/${name}.git\ncd ${name}\nbun install\nbun run dev\n\`\`\`\n\n`;
		const duplicate = source.replace(
			'<!-- template-only -->',
			`${clone('one')}${clone('two')}<!-- template-only -->`
		);
		expect(() => replaceReadmeSource(duplicate, options)).toThrow(/clone block/);
	});

	it.each([
		['an unclosed fence', source.replace('bun run dev\n```\n', 'bun run dev\n')],
		[
			'a closing fence with the wrong marker',
			source.replace('bun run dev\n```', 'bun run dev\n~~~')
		],
		['a closing fence shorter than its opener', source.replace('```bash', '````bash')]
	])('fails closed for $0', (_label, invalid) => {
		expect(() => replaceReadmeSource(invalid, options)).toThrow(/fence|unterminated/i);
	});

	it.each([
		{
			label: 'tilde fences with indentation',
			opening: '   ~~~~bash',
			closing: '  ~~~~',
			lineBreak: '\n'
		},
		{ label: 'CRLF backtick fences', opening: '```bash', closing: '```', lineBreak: '\r\n' }
	])('supports $label', ({ opening, closing, lineBreak }) => {
		const candidate = [
			'# Old',
			'',
			'## Quick Start',
			'',
			opening,
			'git clone https://github.com/old-owner/old-repo.git',
			'cd old-repo',
			'bun install',
			'bun run dev',
			closing,
			'',
			'## Next'
		].join(lineBreak);
		const updated = replaceReadmeSource(candidate, options);

		expect(updated).toContain(
			`git clone https://github.com/northwind/northwind-labs.git${lineBreak}cd ./northwind-labs`
		);
	});

	it('rejects mixed line endings inside the Quick Start block', () => {
		const mixed = replaceReadmeSource(source, options).replace(
			'cd ./northwind-labs\nbun install',
			'cd ./northwind-labs\r\nbun install'
		);
		expect(() => replaceReadmeSource(mixed, options)).toThrow(/mixed line endings/i);
	});

	it('recognizes the generated and historical directory forms', () => {
		const generated = replaceReadmeSource(source, options);
		const historical = generated.replace('cd ./northwind-labs', 'cd northwind-labs');

		expect(replaceReadmeSource(historical, options)).toBe(generated);
		expect(readmeShowsCompletedSetup(source, 'old-owner/old-repo', 'Ship SaaS faster')).toBe(false);
		expect(readmeShowsCompletedSetup(generated, 'northwind/northwind-labs', 'Northwind Labs')).toBe(
			true
		);
		expect(
			readmeShowsCompletedSetup(historical, 'northwind/northwind-labs', 'Northwind Labs')
		).toBe(true);
	});

	it.each([
		{ suffix: '. ', changed: true },
		{ suffix: '.\t', changed: true },
		{ suffix: '.\n', changed: true },
		{ suffix: '.\r\n', changed: true },
		{ suffix: '.', changed: true },
		{ suffix: '.)', changed: true },
		{ suffix: '."', changed: true },
		{ suffix: ".']", changed: true },
		{ suffix: '.git. ', changed: true },
		{ suffix: '.git.)', changed: true },
		{ suffix: '.git."', changed: true },
		{ suffix: ".git.']", changed: true },
		{ suffix: '-tools ', changed: false },
		{ suffix: '_tools ', changed: false },
		{ suffix: '.tools ', changed: false },
		{ suffix: '.git-tools ', changed: false }
	])('uses the exact repository URL boundary before $suffix', ({ suffix, changed }) => {
		const marker = `${options.oldGithubUrl}${suffix}`;
		const linked = source.replace('## Quick Start', `${marker}\n## Quick Start`);
		const updated = replaceReadmeSource(linked, options);
		const expected = `${changed ? options.githubUrl : options.oldGithubUrl}${suffix}`;

		expect(updated).toContain(expected);
	});

	it('handles an old repository name that already contains a period', () => {
		const dottedOptions = {
			...options,
			oldGithubUrl: 'https://github.com/old-owner/old.repo'
		};
		const linked = source
			.replaceAll(options.oldGithubUrl, dottedOptions.oldGithubUrl)
			.replace('Unrelated prose stays.', `${dottedOptions.oldGithubUrl}. `);
		const updated = replaceReadmeSource(linked, dottedOptions);

		expect(updated).toContain(`${options.githubUrl}. `);
	});
});

describe('template setup detects a consistent generated README', () => {
	const liveDemo =
		'> [Live demo!](https://demo.example) The public demo covers the user-facing features.\n\n';
	const bootstrap =
		'# Northwind Labs\n\n## Quick Start\n\n<!-- template-only -->\n\n```bash\nbun create saas-starter@latest my-app\ncd my-app && bun run dev\n```\n\n<!-- /template-only -->\n';
	const converted =
		'# Northwind Labs\n\n## Quick Start\n\n```bash\ngit clone https://github.com/northwind/northwind-labs.git\ncd ./northwind-labs\nbun install\nbun run dev\n```\n';
	const previouslyConverted = converted.replace('cd ./northwind-labs', 'cd northwind-labs');

	it('treats the template bootstrap form as not set up', () => {
		expect(
			readmeShowsCompletedSetup(bootstrap, 'stickerdaniel/saas-starter', 'Northwind Labs')
		).toBe(false);
		expect(readmeShowsCompletedSetup(bootstrap, 'northwind/northwind-labs', 'Northwind Labs')).toBe(
			false
		);
	});

	it('accepts both converted directory forms only for the current repository and brand', () => {
		expect(readmeShowsCompletedSetup(converted, 'northwind/northwind-labs', 'Northwind Labs')).toBe(
			true
		);
		expect(
			readmeShowsCompletedSetup(previouslyConverted, 'northwind/northwind-labs', 'Northwind Labs')
		).toBe(true);
		expect(readmeShowsCompletedSetup(converted, 'someone/other-repo', 'Northwind Labs')).toBe(
			false
		);
		expect(readmeShowsCompletedSetup(converted, 'northwind/northwind-labs', 'Other Brand')).toBe(
			false
		);
	});

	it('requires the escaped generated heading and no template live demo paragraph', () => {
		const escapedHeading = converted.replace('# Northwind Labs', '# Research \\&copy; Labs');
		expect(
			readmeShowsCompletedSetup(escapedHeading, 'northwind/northwind-labs', 'Research &copy; Labs')
		).toBe(true);
		expect(
			readmeShowsCompletedSetup(
				converted.replace('# Northwind Labs', '# Other Brand'),
				'northwind/northwind-labs',
				'Northwind Labs'
			)
		).toBe(false);
		expect(
			readmeShowsCompletedSetup(
				converted.replace('\n\n```bash', `\n\n${liveDemo}\`\`\`bash`),
				'northwind/northwind-labs',
				'Northwind Labs'
			)
		).toBe(false);
		for (const markers of [
			'<!-- template-only -->\n\nCreate a project.\n\n<!-- /template-only -->\n\n',
			'<!-- template-only -->\n\n'
		]) {
			expect(
				readmeShowsCompletedSetup(
					converted.replace('```bash', `${markers}\`\`\`bash`),
					'northwind/northwind-labs',
					'Northwind Labs'
				)
			).toBe(false);
		}
	});

	it('reads the consistent state with CRLF line endings', () => {
		expect(
			readmeShowsCompletedSetup(
				converted.replace(/\n/g, '\r\n'),
				'northwind/northwind-labs',
				'Northwind Labs'
			)
		).toBe(true);
	});

	it('reports not set up when the clone block is missing or ambiguous', () => {
		expect(
			readmeShowsCompletedSetup(
				'# Northwind Labs\n\nprose\n',
				'northwind/northwind-labs',
				'Northwind Labs'
			)
		).toBe(false);
		expect(
			readmeShowsCompletedSetup(converted + converted, 'northwind/northwind-labs', 'Northwind Labs')
		).toBe(false);
	});
});

describe('template setup contact email', () => {
	it('enforces the 64-byte UTF-8 localpart boundary', () => {
		const astralLetter = '𐐀';
		expect(parseContactEmail(`${astralLetter.repeat(16)}@example.de`)?.user).toBe(
			astralLetter.repeat(16)
		);
		expect(parseContactEmail(`${astralLetter.repeat(17)}@example.de`)).toBeUndefined();
		expect(parseContactEmail(`${'é'.repeat(33)}@example.de`)).toBeUndefined();
	});

	it('enforces the combined 254-byte SMTP path boundary', () => {
		expect(parseContactEmail(`${'a'.repeat(64)}@${asciiDomainOfLength(189)}`)).toBeDefined();
		expect(parseContactEmail(`${'a'.repeat(64)}@${asciiDomainOfLength(190)}`)).toBeUndefined();
		expect(parseContactEmail(`a@${asciiDomainOfLength(252)}`)).toBeDefined();
		expect(parseContactEmail(`a@${asciiDomainOfLength(253)}`)).toBeUndefined();
	});

	it('measures Unicode localparts as UTF-8 and Unicode domains after IDNA conversion', () => {
		const unicodeLocal = 'é'.repeat(32);
		expect(parseContactEmail(`${unicodeLocal}@${asciiDomainOfLength(189)}`)).toBeDefined();
		expect(parseContactEmail(`${unicodeLocal}@${asciiDomainOfLength(190)}`)).toBeUndefined();

		const unicodeDomainAtLimit = `münchen.${asciiDomainOfLength(174)}`;
		const unicodeDomainOverLimit = `münchen.${asciiDomainOfLength(175)}`;
		expect(parseContactEmail(`${'a'.repeat(64)}@${unicodeDomainAtLimit}`)).toBeDefined();
		expect(parseContactEmail(`${'a'.repeat(64)}@${unicodeDomainOverLimit}`)).toBeUndefined();
	});

	it.each([
		{
			value: 'kontakt@northwind-labs.de',
			parts: { user: 'kontakt', domain: 'northwind-labs', tld: 'de' }
		},
		{ value: 'a@mail.example.com', parts: { user: 'a', domain: 'mail', tld: 'example.com' } },
		{
			value: 'first.last@example.co.uk',
			parts: { user: 'first.last', domain: 'example', tld: 'co.uk' }
		},
		{
			value: "jörg+o'connor@münchen.example",
			parts: { user: "jörg+o'connor", domain: 'münchen', tld: 'example' }
		}
	])('splits $value into three parts', ({ value, parts }) => {
		expect(parseContactEmail(value)).toEqual(parts);
	});

	// Extra at signs, whitespace, and empty domain labels must be rejected.
	it.each([
		'a@b@c.de',
		'erste person@example.de',
		'a@ex ample.de',
		'a@example .de',
		'a@.de',
		'a@example..de',
		'a@example.',
		'a@-example.de',
		'a@example-.de',
		`a@${'d'.repeat(64)}.de`,
		`a@${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(63)].join('.')}`,
		'a?subject=changed@example.de',
		'a#fragment@example.de',
		'a/path@example.de',
		'a%20name@example.de',
		'a..b@example.de',
		'.a@example.de',
		'a.@example.de',
		'@example.de',
		'plain-text'
	])('rejects %s', (value) => {
		expect(parseContactEmail(value)).toBeUndefined();
	});
});

describe('template setup manifest metadata', () => {
	it('renames the worker without touching the trailing comment', () => {
		expect(replaceWranglerNameSource('name = "old" # keep me\nmain = "x"\n', 'new-name')).toBe(
			'name = "new-name" # keep me\nmain = "x"\n'
		);
	});

	it('renames only the root worker when environments have their own names', () => {
		const source =
			'name = "base-worker"\nmain = "x"\n\n[env.staging]\nname = "staging-worker" # keep me\n';
		expect(replaceWranglerNameSource(source, 'new-name')).toBe(
			'name = "new-name"\nmain = "x"\n\n[env.staging]\nname = "staging-worker" # keep me\n'
		);
	});

	it('ignores table and name syntax inside multiline TOML strings', () => {
		const source = `description = """
name = "basic-string"
[example.basic]
"""
literal = '''
name = "literal-string"
[example.literal]
'''
name = "base-worker"
main = "x"

[env.staging]
name = "staging-worker"
`;
		const updated = replaceWranglerNameSource(source, 'new-name');

		expect(updated).toBe(source.replace('name = "base-worker"', 'name = "new-name"'));
		expect(updated).toContain('name = "basic-string"\n[example.basic]');
		expect(updated).toContain('name = "literal-string"\n[example.literal]');
		expect(updated).toContain('[env.staging]\nname = "staging-worker"');
	});

	it.each([
		'name = """base-worker"""\n\n[env.staging]\nname = "staging-worker"\n',
		"name = '''base-worker'''\n\n[env.staging]\nname = \"staging-worker\"\n"
	])('fails closed when the root name uses a multiline string', (source) => {
		expect(() => replaceWranglerNameSource(source, 'new-name')).toThrow(/name assignment/);
	});

	it('fails before writes when the root worker name is missing or ambiguous', () => {
		expect(() =>
			replaceWranglerNameSource('[env.staging]\nname = "staging-worker"\n', 'new')
		).toThrow(/found 0/);
		expect(() => replaceWranglerNameSource('name = "a"\nname = "b"\n', 'new')).toThrow(/found 2/);
	});

	it('renames the Worker in the stack product config of the workspace tree', () => {
		const source = readFileSync(new URL('../infra/product.ts', import.meta.url), 'utf8').split(
			'\n'
		);
		const renamed = replaceWorkerNameSource(
			'infra/product.ts',
			source.join('\n'),
			'northwind-labs'
		).split('\n');

		expect(renamed).toHaveLength(source.length);
		expect(renamed.filter((line, index) => line !== source[index])).toEqual([
			"\tname: 'northwind-labs',"
		]);
	});

	it('fails before writes when the product config names no Worker', () => {
		expect(() =>
			replaceWorkerNameSource('infra/product.ts', "export const STACK_NAME = 'X';\n", 'new')
		).toThrow(/found 0/);
	});

	it('syncs only the lockfile root name', () => {
		const lock =
			'{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "saas-starter",\n      "dependencies": {\n        "zod": "4.4.2"\n      }\n    }\n  }\n}\n';
		const updated = replaceLockRootNameSource(lock, 'northwind-labs');

		expect(updated).toBe(lock.replace('"name": "saas-starter"', '"name": "northwind-labs"'));
		expect(updated).toContain('"zod": "4.4.2"');
	});

	it('fails before writes when the lockfile root name is missing', () => {
		expect(() => replaceLockRootNameSource('{"lockfileVersion": 1}', 'new')).toThrow(/found 0/);
	});
});

describe('template setup interactive answers', () => {
	const isPositive: (value: string) => string | undefined = (value) =>
		/^[a-z]+$/.test(value) ? undefined : 'must be lowercase letters';

	it('asks again until the answer validates', async () => {
		const answers = ['Nope!', '123', 'valid'];
		const problems: string[] = [];
		const result = await askUntilValid(
			async () => answers.shift(),
			'Value',
			'fallback',
			isPositive,
			(problem) => problems.push(problem)
		);

		expect(result).toBe('valid');
		expect(problems).toEqual(['must be lowercase letters', 'must be lowercase letters']);
	});

	it('gives up when the input ends', async () => {
		expect(
			await askUntilValid(
				async () => undefined,
				'Value',
				'fallback',
				isPositive,
				() => {}
			)
		).toBeUndefined();
	});
});

describe('template setup legal address', () => {
	const fields = {
		streetAddress: '1 Main Street',
		postalCode: '12345',
		addressLocality: 'Berlin',
		addressCountry: 'DE'
	};

	it('reads four string fields and keeps fork-owned keys for the rewrite', () => {
		const address = { ...fields, addressRegion: 'BE' };
		expect(readLegalAddress({ address })).toEqual({ kind: 'fields', fields, object: address });
	});

	it('reports the single string earlier setups wrote as legacy', () => {
		expect(readLegalAddress({ address: 'Line 1\nLine 2' })).toEqual({
			kind: 'legacy',
			text: 'Line 1\nLine 2'
		});
	});

	it.each([
		['a missing address', {}],
		['a missing field', { address: { ...fields, postalCode: undefined } }],
		['a numeric field', { address: { ...fields, postalCode: 12345 } }],
		['an array', { address: ['1 Main Street'] }],
		['null', { address: null }]
	])('rejects %s', (_label, config) => {
		expect(() => readLegalAddress(config)).toThrow(/Unsupported LEGAL_CONFIG\.address/);
	});

	it.each([
		['addressCountry', 'US', undefined],
		['addressCountry', 'us', /two uppercase letters/],
		['addressCountry', 'USA', /two uppercase letters/],
		['postalCode', ' ', /postal-code must not be empty/],
		['addressLocality', 'Berlin\nMitte', /city must be a single line/]
	] as const)('validates %s %j', (key, value, problem) => {
		const result = validateAddressField(key, value);
		if (problem) expect(result).toMatch(problem);
		else expect(result).toBeUndefined();
	});
});
