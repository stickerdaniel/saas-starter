import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { runsWhen } from '../../scripts/github-expression.ts';
import { REPO_ROOT } from '../app.ts';
import { httpsStandIn, runStep } from './https-stand-in.ts';
import { removeTempDirs } from './temp-dirs.ts';

const REPOSITORY = 'example/app';
const BOT = 'github-actions[bot]';

interface Issue {
	readonly title: string;
	readonly html_url: string;
	readonly user: string;
	state: 'open' | 'closed';
}

const { jobs } = Bun.YAML.parse(
	readFileSync(path.join(REPO_ROOT, '.github/workflows/preview-cleanup.yml'), 'utf8')
) as {
	jobs: Record<
		string,
		{ if: string; steps: ReadonlyArray<{ run?: string; env?: Record<string, string> }> }
	>;
};
const report = jobs['host-report'];
const script = report?.steps[0];

afterAll(removeTempDirs);

async function repository() {
	const issues: Issue[] = [];
	const add = (title: string, user: string) => {
		const issue: Issue = {
			title,
			user,
			state: 'open',
			html_url: `https://github.test/${REPOSITORY}/issues/${issues.length + 1}`
		};
		issues.push(issue);
		return issue;
	};
	const server = await httpsStandIn(async (request) => {
		const { pathname, searchParams } = new URL(request.url);
		if (pathname !== `/api/v3/repos/${REPOSITORY}/issues`)
			return new Response(null, { status: 404 });
		if (request.method === 'POST') {
			const { title } = (await request.json()) as { title: string };
			return Response.json(add(title, BOT), { status: 201 });
		}
		return Response.json(
			issues.filter(
				({ state, user }) =>
					state === searchParams.get('state') && user === searchParams.get('creator')
			)
		);
	});
	const finish = async (result: string, event = 'schedule') => {
		const status = {
			success: result === 'success',
			failure: result === 'failure',
			cancelled: false
		};
		const contexts = { github: { event_name: event }, needs: { host: { result } } };
		if (!runsWhen(report?.if, contexts, status)) return;
		const { exitCode, stderr } = await runStep(script?.run, {
			PATH: process.env.PATH,
			HOME: server.home,
			SSL_CERT_FILE: server.cert,
			GH_HOST: server.host,
			GH_ENTERPRISE_TOKEN: 'token',
			GITHUB_REPOSITORY: REPOSITORY,
			TITLE: script?.env?.TITLE,
			RUN_URL: 'https://github.test/run'
		});
		expect(stderr).toBe('');
		expect(exitCode).toBe(0);
	};
	return { issues, add, finish, [Symbol.asyncDispose]: server.stop };
}

describe('report of a failed host cleanup', () => {
	it('opens one issue for two failed scheduled runs, and a new one after it is closed', async () => {
		await using repo = await repository();
		await repo.finish('failure');
		await repo.finish('failure');
		expect(repo.issues).toHaveLength(1);

		repo.issues[0]!.state = 'closed';
		await repo.finish('failure');
		expect(repo.issues.map(({ state }) => state)).toEqual(['closed', 'open']);
	});

	it('opens none for a green run, a skipped run and a failed run of another event', async () => {
		await using repo = await repository();
		await repo.finish('success');
		await repo.finish('skipped');
		await repo.finish('failure', 'pull_request_target');
		await repo.finish('failure', 'workflow_dispatch');
		expect(repo.issues).toEqual([]);
	});

	it('takes no issue of another author for its own', async () => {
		await using repo = await repository();
		repo.add(script?.env?.TITLE ?? '', 'stranger');
		await repo.finish('failure');
		expect(repo.issues.map(({ user }) => user)).toEqual(['stranger', BOT]);
	});
});
