import type { Edit } from '../replacements.ts';

const PROJECTS = String.raw`/**
 * The names of the Vitest projects in configPath: the inline entries of its projects array, or
 * the one project of its test block. A name that is neither a string literal nor the one of
 * toolingTestSettings throws, so a project written in another form fails the matrix check
 * instead of escaping it.
 */
function vitestProjects(configPath: string): string[] {
	const source = ts.createSourceFile(
		configPath,
		fs.readFileSync(configPath, 'utf-8'),
		ts.ScriptTarget.Latest,
		true
	);
	const arrays: ts.ArrayLiteralExpression[] = [];
	const tests: ts.Expression[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isPropertyAssignment(node) && node.name.getText() === 'projects') {
			if (ts.isArrayLiteralExpression(node.initializer)) arrays.push(node.initializer);
		} else if (ts.isPropertyAssignment(node) && node.name.getText() === 'test') {
			tests.push(node.initializer);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	const property = (node: ts.Expression, key: string) =>
		ts.isObjectLiteralExpression(node)
			? node.properties.find(
					(entry): entry is ts.PropertyAssignment =>
						ts.isPropertyAssignment(entry) && entry.name.getText() === key
				)?.initializer
			: undefined;
	const nameOf = (test: ts.Expression | undefined): string => {
		const name = test && property(test, 'name');
		if (name && ts.isStringLiteralLike(name)) return name.text;
		if (test && /\btoolingTestSettings\b/.test(test.getText())) return toolingTestSettings.name;
		throw new Error('cannot read the name of the Vitest project ' + (test?.getText() ?? configPath));
	};
	if (arrays.length > 1) throw new Error('expected one projects array, found ' + arrays.length);
	if (arrays.length === 1) {
		return arrays[0]!.elements.map((element) => nameOf(property(element, 'test')));
	}
	if (tests.length !== 1) throw new Error('expected one test block, found ' + tests.length);
	return [nameOf(tests[0])];
}

/** Every workspace whose tests run in the unit shards, with its Vitest config and test script. */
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

const SHARDS = String.raw`	it('runs every Vitest project as one complete set of shards', () => {
		const root = path.resolve(import.meta.dirname, '..');
		const expected = UNIT_WORKSPACES.flatMap(([workspace, config, script]) => {
			const projects = vitestProjects(path.join(root, config));
			expect(projects.length, 'no Vitest project found in ' + config).toBeGreaterThan(0);
			return projects.map((project) => workspace + ' ' + script + ' ' + project);
		});

		const shards = workflow.jobs['unit-test-shards'];
		const byProject = new Map<string, Array<{ shard: number; count: number }>>();
		for (const row of shards?.strategy?.matrix?.include ?? []) {
			const key = row.workspace + ' ' + row.script + ' ' + row.project;
			byProject.set(key, [...(byProject.get(key) ?? []), row]);
		}
		expect([...byProject.keys()].sort()).toEqual([...expected].sort());
		for (const [project, rows] of byProject) {
			const count = rows[0]!.count;
			expect(
				rows.map((row) => [row.shard, row.count]),
				project + ' shards'
			).toEqual(Array.from({ length: count }, (_, index) => [index + 1, count]));
		}
		expect(shards?.steps.map((step) => step.run)).toContain(
			'bun run --cwd $' +
				'{{ matrix.workspace }} $' +
				'{{ matrix.script }} --project=$' +
				'{{ matrix.project }} --shard=$' +
				'{{ matrix.shard }}/$' +
				'{{ matrix.count }}'
		);
	});
});

`;

export const UNIT_SHARDS_TEST_EDITS: readonly Edit[] = [
	{
		from: '/**\n * The names of the inline Vitest projects',
		until: "describe.skipIf(process.platform === 'win32')('required Unit Tests check'",
		to: PROJECTS
	},
	[
		'matrix?: { include?: Array<{ project: string; shard: number; count: number }> };',
		'matrix?: {\n\t\t\t\t\t\tinclude?: Array<{\n\t\t\t\t\t\t\tworkspace: string;\n\t\t\t\t\t\t\tscript: string;\n\t\t\t\t\t\t\tproject: string;\n\t\t\t\t\t\t\tshard: number;\n\t\t\t\t\t\t\tcount: number;\n\t\t\t\t\t\t}>;\n\t\t\t\t\t};'
	],
	{
		from: "\tit('runs every Vitest project as one complete set of shards', () => {",
		until: "describe.skipIf(process.platform === 'win32')('lint job source identity'",
		to: SHARDS
	}
];
