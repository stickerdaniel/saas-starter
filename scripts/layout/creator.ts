import {
	CHECKER_HARNESS_EDITS,
	COMMAND_RECORDER_EDITS,
	CREATOR_GUARD_TEST_EDITS
} from './checker-harness.ts';
import type { Edit, Replacement } from './replacements.ts';

const WORKSPACE_CREATOR_STATE = `const CREATOR_SCRIPTS = ['typecheck', 'test', 'build', 'test:packed'] as const;

export function creatorPackageState<O extends Owner>(layout: CheckLayout<O>): 'present' | 'absent' {
	const child = path.join(REPO_ROOT, layout.owners['create-saas-starter'].directory);
	const workflow = path.join(REPO_ROOT, '.github/workflows/create-saas-starter.yml');
	const root = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as unknown;
	if (!root || typeof root !== 'object' || Array.isArray(root)) {
		fail('Invalid root package.json: expected a manifest object.');
	}
	const scripts = (root as { scripts?: unknown }).scripts;
	if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
		fail('Invalid root package.json: expected scripts.');
	}
	const commands = scripts as Record<string, unknown>;
	const declared = MAINTAINER_CLI_SCRIPTS.filter((name) => Object.hasOwn(commands, name));
	if (declared.length > 0) {
		fail(
			\`Inconsistent creator package: the root manifest declares \${declared.join(', ')}; the creator's scripts belong to its own manifest.\`
		);
	}
	const invoked = Object.values(commands).some(
		(command) => typeof command === 'string' && referencesMaintainerCli(command)
	);
	const inspect = (target: string): ReturnType<typeof lstatSync> | undefined => {
		try {
			return lstatSync(target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw error;
		}
	};
	const childStat = inspect(child);
	const workflowStat = inspect(workflow);
	if (!childStat && !workflowStat && !invoked) return 'absent';
	if (
		!childStat?.isDirectory() ||
		childStat.isSymbolicLink() ||
		!workflowStat?.isFile() ||
		workflowStat.isSymbolicLink()
	) {
		fail(
			'Inconsistent creator package: maintain the creator workspace, its workflow and the root scripts that name it, or remove them together during setup.'
		);
	}
	const manifest = inspect(path.join(child, 'package.json'));
	if (!manifest?.isFile() || manifest.isSymbolicLink()) {
		fail('Inconsistent creator package: child package.json is missing or invalid.');
	}
	let childScripts: Readonly<Record<string, unknown>> = {};
	try {
		const parsed = JSON.parse(readFileSync(path.join(child, 'package.json'), 'utf8')) as unknown;
		const declared =
			parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as { scripts?: unknown }).scripts
				: undefined;
		if (
			!declared ||
			typeof declared !== 'object' ||
			Array.isArray(declared) ||
			Object.values(declared).some((command) => typeof command !== 'string')
		)
			throw new Error('Invalid child scripts');
		childScripts = declared as Record<string, unknown>;
	} catch {
		fail('Inconsistent creator package: child package.json is malformed.');
	}
	const missing = CREATOR_SCRIPTS.filter((name) => !Object.hasOwn(childScripts, name));
	if (missing.length > 0) {
		fail(\`Inconsistent creator package: its package.json lacks the scripts \${missing.join(', ')}.\`);
	}
	return 'present';
}


`;

export const CREATOR_CHECKER_EDITS: readonly Edit[] = [
	{
		from: "export function creatorPackageState<O extends Owner>(layout: CheckLayout<O>): 'present' | 'absent' {",
		until: '/**\n * Refuse a varlock install that bun.lock does not resolve.',
		to: WORKSPACE_CREATOR_STATE
	}
];

const WORKSPACE_CREATOR_SEED = `	const child = path.join(repository, 'packages/create-saas-starter');
	const workflow = path.join(repository, '.github/workflows/create-saas-starter.yml');
	if (state === 'absent') {
		rmSync(child, { recursive: true, force: true });
		rmSync(workflow, { force: true });
	} else {
		mkdirSync(path.join(child, 'src'), { recursive: true });
		writeFileSync(path.join(child, 'src/options.ts'), 'export const option = true;\\n');
		writeFileSync(path.join(child, 'tsconfig.json'), '{}\\n');
		mkdirSync(path.dirname(workflow), { recursive: true });
		writeFileSync(workflow, 'name: creator\\n');
		if (state === 'present')
			writeFileSync(
				path.join(child, 'package.json'),
				seed.childManifest ??
					'{"name":"create-saas-starter","scripts":{"typecheck":"tsc --noEmit","test":"vitest run","build":"bun scripts/build.ts","test:packed":"bun scripts/test-packed.ts","knip":"knip"}}\\n'
			);
		else rmSync(path.join(child, 'package.json'), { force: true });
	}
	Object.assign(manifest.scripts, seed.scripts);
	writeFileSync(manifestPath, JSON.stringify(manifest, null, '\\t') + '\\n');
	const observed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
		scripts: Record<string, string>;
	};
	expect(Object.hasOwn(observed.scripts, 'install:cli')).toBe(false);
`;

const CREATOR_GUARD_CASES = `	it('rejects a creator workspace whose workflow is gone before command dispatch', () => {
		const checkout = createCheckerClone('present');
		rmSync(path.join(checkout.repository, '.github/workflows/create-saas-starter.yml'));
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			const output = \`\${result.stdout}\${result.stderr}\`;
			expect(result.status, output).toBe(1);
			expect(output).toContain('Inconsistent creator package: maintain the creator workspace');
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('rejects a creator workspace without one of its scripts before command dispatch', () => {
		const checkout = createCheckerClone('present', {
			childManifest:
				'{"name":"create-saas-starter","scripts":{"typecheck":"tsc --noEmit","test":"vitest run","test:packed":"bun scripts/test-packed.ts","knip":"knip"}}\\n'
		});
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			const output = \`\${result.stdout}\${result.stderr}\`;
			expect(result.status, output).toBe(1);
			expect(output).toContain('its package.json lacks the scripts build');
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

`;

const FILTER_CASES = `	it('recognizes a filter that names the creator workspace', () => {
		for (const command of [
			'bun run --filter create-saas-starter build',
			'bun run --filter=create-saas-starter build',
			'bun run --filter create-saas-"starter" build',
			"bun --filter 'create-saas-starter' test",
			'bun run -F create-saas-starter build',
			'echo --filter create-saas-starter | sh'
		]) {
			expect(referencesMaintainerCli(command), command).toBe(true);
		}
		for (const command of [
			'echo --filter create-saas-starter',
			'printf "%s" --filter=create-saas-starter',
			'bun run --filter create-saas-starter-docs build',
			'bun run --filter app build'
		]) {
			expect(referencesMaintainerCli(command), command).toBe(false);
		}
	});

`;

export const CREATOR_REPLACEMENTS: readonly Replacement[] = [
	{
		from: 'scripts/template-setup.ts',
		sha256: '338e4a55411cc287f6179e836d2936c2594529afd52849c8ed2c269e8eb0d735',
		content: [
			[
				'\tpath: /(?<![\\w.-])packages[\\\\/]create-saas-starter(?=$|[\\\\/\\s;&|()<>])/\n',
				'\tpath: /(?<![\\w.-])packages[\\\\/]create-saas-starter(?=$|[\\\\/\\s;&|()<>])/,\n\tfilter: /(?<![^\\s;&|()<>])(?:--filter|-F)(?:=|\\s+)create-saas-starter(?![^\\s;&|()<>])/\n'
			],
			[
				'\t\t\tMAINTAINER_CLI_REFERENCE.script.test(segment!)\n',
				'\t\t\t(MAINTAINER_CLI_REFERENCE.script.test(segment!) ||\n\t\t\t\tMAINTAINER_CLI_REFERENCE.filter.test(segment!))\n'
			]
		]
	},
	{
		from: 'scripts/template-setup.test.ts',
		sha256: '77149dffe639d093841960a0f6ec7bbe1518f945163f1e19d44b2b2287212ceb',
		content: [
			{
				from: "\tit('recognizes the creator directory only as a complete path component', () => {",
				until: "\tit('recognizes the creator directory only as a complete path component', () => {",
				to: FILTER_CASES
			}
		]
	},
	{
		from: 'scripts/static-checks.knip-types.test.ts',
		sha256: '37cb6eb562285d82903db420e73e3c7e67f94ba1789c620cc4e06ae176889e96',
		content: [
			{
				from: "\tit('propagates a create-saas-starter Knip failure', () => {",
				until: "\tit('propagates a create-saas-starter Knip failure', () => {",
				to: CREATOR_GUARD_CASES
			},
			...CREATOR_GUARD_TEST_EDITS
		]
	},
	{
		from: 'scripts/__fixtures__/static-checks/knip-harness.ts',
		sha256: '9bd380b5c153f014f2b3049ba79af470e3d822b61c3a1144b9278a33dc63827e',
		content: [
			{
				from: '\tconst template = JSON.parse(\n',
				until: '\texpect(observed.scripts).toMatchObject(seed.scripts ?? {});',
				to: WORKSPACE_CREATOR_SEED
			},
			...CHECKER_HARNESS_EDITS
		]
	},
	{
		from: 'scripts/__fixtures__/static-checks/command-recorder.ts',
		sha256: '2ddcb36dc6bfc8a1104e05871c26a98d4af7af3a2dfdc0c36e29a1ca2e546a5b',
		content: COMMAND_RECORDER_EDITS
	}
];
