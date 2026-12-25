import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { interpolate, runsWhen } from '../../scripts/github-expression.ts';
import { REPO_ROOT } from '../app.ts';
import { runStep } from './https-stand-in.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const REPOSITORY = 'example/app';
const WORKFLOW = '.github/workflows/docker-preview.yml';
const CONNECT = '.github/actions/connect-host/action.yml';
const DEPLOY = 'infra/deploy.ts';

const { jobs } = Bun.YAML.parse(readFileSync(path.join(REPO_ROOT, WORKFLOW), 'utf8')) as {
	jobs: Record<
		string,
		{
			if: string;
			outputs?: Record<string, string>;
			steps: ReadonlyArray<{ id?: string; run?: string }>;
		}
	>;
};

afterAll(removeTempDirs);

async function pullRequestFrom(files: readonly string[]) {
	const head = await tempDir('docker-preview-branch-');
	for (const file of files) {
		mkdirSync(path.dirname(path.join(head, file)), { recursive: true });
		writeFileSync(path.join(head, file), '');
	}
	const output = path.join(head, 'output');
	writeFileSync(output, '');
	const step = jobs.branch?.steps.find(({ run }) => run !== undefined);
	const { exitCode, stdout } = await runStep(`cd '${head}'\n${step?.run}`, {
		PATH: process.env.PATH,
		GITHUB_OUTPUT: output,
		GITHUB_REPOSITORY: REPOSITORY,
		GITHUB_WORKFLOW_REF: `${REPOSITORY}/${WORKFLOW}@refs/pull/7/merge`
	});
	const written = Object.fromEntries(
		readFileSync(output, 'utf8')
			.split('\n')
			.filter(Boolean)
			.map((line) => line.split('=') as [string, string])
	);
	const outputs = Object.fromEntries(
		Object.entries(jobs.branch?.outputs ?? {}).map(([name, value]) => [
			name,
			interpolate(value, { steps: { [step?.id ?? '']: { outputs: written } } })
		])
	);
	const status = { success: exitCode === 0, failure: exitCode !== 0, cancelled: false };
	const deploys = runsWhen(jobs.deploy?.if, { needs: { branch: { outputs } } }, status);
	return { exitCode, stdout, deploys };
}

describe('Docker preview of an older branch', () => {
	it.each([
		['knows the host and claims no address', [CONNECT, DEPLOY]],
		['does not know the host', [DEPLOY]]
	])('deploys nothing from a branch that %s, and ends green', async (_case, files) => {
		const { exitCode, stdout, deploys } = await pullRequestFrom(files);
		expect(exitCode).toBe(0);
		expect(deploys).toBe(false);
		expect(stdout).toContain('Update the branch from main.');
	});

	it('deploys a branch that has the workflow', async () => {
		expect(await pullRequestFrom([WORKFLOW, CONNECT, DEPLOY])).toEqual({
			exitCode: 0,
			stdout: '',
			deploys: true
		});
	});
});
