import type { Edit } from '../replacements.ts';

const UNIT_WORKSPACES = String.raw`/** Every workspace whose tests run in the unit shards, with its Vitest config and test script. */
const UNIT_WORKSPACES = [
	['.', 'vitest.tooling.config.ts', 'test:root'],
	['apps/web', 'apps/web/vite.config.ts', 'test:files'],
	['packages/backend', 'packages/backend/vitest.config.ts', 'test:files'],
	['packages/ui', 'packages/ui/vitest.config.ts', 'test:files'],
	['packages/emails', 'packages/emails/vitest.config.ts', 'test:files'],
	['packages/tooling', 'packages/tooling/vitest.config.ts', 'test:files'],
	['packages/eslint-plugin', 'packages/eslint-plugin/vitest.config.ts', 'test:files']
] as const;

`;

const EXPECTED = `		const root = path.resolve(import.meta.dirname, '..');
		const projects = UNIT_WORKSPACES.flatMap(([workspace, config, script]) => {
			const names = vitestProjects(path.join(root, config));
			expect(names.length, \`no Vitest project found in \${config}\`).toBeGreaterThan(0);
			return names.map((project) => \`\${workspace} \${script} \${project}\`);
		});
`;

export const UNIT_SHARDS_TEST_EDITS: readonly Edit[] = [
	[
		"describe.skipIf(process.platform === 'win32')('required Unit Tests check'",
		UNIT_WORKSPACES + "describe.skipIf(process.platform === 'win32')('required Unit Tests check'"
	],
	[
		'matrix?: { include?: Array<{ project: string; shard: number; count: number }> };',
		'matrix?: {\n\t\t\t\t\t\tinclude?: Array<{\n\t\t\t\t\t\t\tworkspace: string;\n\t\t\t\t\t\t\tscript: string;\n\t\t\t\t\t\t\tproject: string;\n\t\t\t\t\t\t\tshard: number;\n\t\t\t\t\t\t\tcount: number;\n\t\t\t\t\t\t}>;\n\t\t\t\t\t};'
	],
	{
		from: "\t\tconst projects = vitestProjects(path.resolve(import.meta.dirname, '../vite.config.ts'));\n",
		until: '\n\t\tconst shards = workflow.jobs',
		to: EXPECTED
	},
	[
		'\t\t\tbyProject.set(row.project, [...(byProject.get(row.project) ?? []), row]);\n',
		'\t\t\tconst key = `${row.workspace} ${row.script} ${row.project}`;\n\t\t\tbyProject.set(key, [...(byProject.get(key) ?? []), row]);\n'
	],
	[
		"'bun run test:unit --project=${{ matrix.project }} --shard=${{ matrix.shard }}/${{ matrix.count }}'",
		"'bun run --cwd ${{ matrix.workspace }} ${{ matrix.script }} --project=${{ matrix.project }} --shard=${{ matrix.shard }}/${{ matrix.count }}'"
	]
];
