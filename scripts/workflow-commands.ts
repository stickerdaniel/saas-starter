import path from 'node:path';

const TEST_RUN = /^bun run (?:--cwd ([\w./-]+) )?(test:[\w-]+) (.+)$/;
const TEST_NAME_OPTION = / -t '([^']*)'$/;
const DEFAULT_INCLUDE = ['**/*.test.ts'];

export interface TestRun {
	workspace: string;
	script: string;
	files: string[];
	name: string | undefined;
}

/** The workspace, script and test files of a `bun run [--cwd <workspace>] test:<name> <files>` line. */
export function testRun(command: string): TestRun | undefined {
	const match = TEST_RUN.exec(command);
	if (match === null) return undefined;
	const [, workspace = '', script = '', rest = ''] = match;
	return {
		workspace,
		script,
		files: rest.replace(TEST_NAME_OPTION, '').split(' '),
		name: TEST_NAME_OPTION.exec(rest)?.[1]
	};
}

/** The repository paths a run starts as whole files: none when a test name narrows it. */
export function wholeFiles({ workspace, files, name }: TestRun): string[] {
	return name !== undefined ? [] : files.map((file) => path.posix.join(workspace, file));
}

/** Whether a workflow line starts tests: a test script run or any Vitest start. */
export function startsTests(command: string): boolean {
	return TEST_RUN.test(command) || command.includes('vitest');
}

/** The workspace that holds a test, by the longest directory that prefixes it, else the root. */
export function workspaceOf(workspaces: readonly string[], test: string): string {
	return (
		workspaces
			.filter((workspace) => workspace !== '' && test.startsWith(`${workspace}/`))
			.sort((a, b) => b.length - a.length)[0] ?? ''
	);
}

/** Whether the root Vitest config collects a file by its include and exclude globs. */
export function rootCollects(
	test: { include?: readonly string[]; exclude?: readonly string[] } | undefined,
	file: string
): boolean {
	const { include = DEFAULT_INCLUDE, exclude = [] } = test ?? {};
	return (
		include.some((glob) => path.posix.matchesGlob(file, glob)) &&
		!exclude.some((glob) => path.posix.matchesGlob(file, glob))
	);
}
