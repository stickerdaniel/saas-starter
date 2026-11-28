import { spawnSync } from 'node:child_process';
import { StaleInput, treeFiles, type Run } from './run.ts';

export function checkIgnores(run: Run): void {
	const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
		cwd: run.checkout,
		encoding: 'utf8',
		input: treeFiles(run).join('\n'),
		maxBuffer: 64 * 1024 * 1024
	});
	const ignored = result.stdout.split('\n').filter(Boolean);
	if (result.status !== 0 && result.status !== 1) {
		throw new Error(`git check-ignore failed: ${result.stderr}`);
	}
	if (ignored.length) {
		throw new StaleInput(
			`The ignore rules of the tree ignore paths that the tree tracks:\n${ignored.join('\n')}`
		);
	}
}

export function checkGraph(run: Run): void {
	if (!run.inputs.repositoryChecks) return;
	const result = spawnSync(
		process.execPath,
		['scripts/check-workspace-graph.ts', '--files-from=-'],
		{
			cwd: run.checkout,
			encoding: 'utf8',
			input: treeFiles(run).join('\0'),
			maxBuffer: 64 * 1024 * 1024
		}
	);
	if (result.status !== 0) {
		throw new StaleInput(
			`The workspace graph check fails on the tree:\n${result.stderr.trimEnd()}`
		);
	}
}
