import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '../app.ts';
import { PRODUCT } from '../product.ts';
import { httpsStandIn, runStep } from './https-stand-in.ts';
import { removeTempDirs } from './temp-dirs.ts';

const REPOSITORY = 'example/app';
const BOT = 'github-actions[bot]';
const SHA = '54c8cfcbc98d1a62d09d07f5ef8791fe154c6f3c';
const ORIGIN = 'https://example-previews.dev';
const RUN_URL = 'https://github.test/run';
const { maxStages, expireAfterDays } = PRODUCT.preview;

const { jobs } = Bun.YAML.parse(
	readFileSync(path.join(REPO_ROOT, '.github/workflows/docker-preview.yml'), 'utf8')
) as { jobs: Record<string, { steps: ReadonlyArray<{ run?: string }> }> };
const script = jobs.comment?.steps[0]?.run;

interface Comment {
	readonly id: number;
	readonly user: { readonly login: string };
	body: string;
}

afterAll(removeTempDirs);

async function pullRequest(state = 'open', sha = SHA) {
	const comments: Comment[] = [];
	const add = (body: string, login = BOT) => {
		const comment = { id: comments.length + 1, user: { login }, body };
		comments.push(comment);
		return comment;
	};
	const api = `/api/v3/repos/${REPOSITORY}`;
	const server = await httpsStandIn(async (request) => {
		const { pathname } = new URL(request.url);
		const route = `${request.method} ${pathname.replace(api, '')}`;
		if (route === 'GET /pulls/7') return Response.json({ state, head: { sha } });
		if (route === 'GET /issues/7/comments') return Response.json(comments);
		const written = async () => ((await request.json()) as { body: string }).body;
		if (route === 'POST /issues/7/comments')
			return Response.json(add(await written()), { status: 201 });
		const edited = comments.find(({ id }) => route === `PATCH /issues/comments/${id}`);
		if (!edited) return new Response(null, { status: 404 });
		edited.body = await written();
		return Response.json(edited);
	});
	const report = async (outputs: { site?: string; refused?: string }) => {
		const { exitCode, stderr, stdout } = await runStep(script, {
			PATH: process.env.PATH,
			HOME: server.home,
			SSL_CERT_FILE: server.cert,
			GH_HOST: server.host,
			GH_ENTERPRISE_TOKEN: 'token',
			GITHUB_REPOSITORY: REPOSITORY,
			PR_NUMBER: '7',
			HEAD_SHA: SHA,
			SITE_URL: outputs.site ?? '',
			REFUSED: outputs.refused ?? '',
			DEPLOY_PREVIEW_ORIGIN: ORIGIN,
			RUN_URL
		});
		expect(stderr).toBe('');
		expect(exitCode).toBe(0);
		return stdout;
	};
	return { comments, add, report, [Symbol.asyncDispose]: server.stop };
}

const address = (slot: number) => `https://slot-${slot}.example-previews.dev`;

describe('comment of a Docker preview', () => {
	it('names every address of the host, the commit and the expiry in one comment', async () => {
		await using pull = await pullRequest();
		for (let slot = 1; slot <= maxStages; slot++) {
			await pull.report({ site: address(slot) });
			expect(pull.comments).toHaveLength(1);
			expect(pull.comments[0]?.body).toContain(`| 54c8cfc | ${address(slot)} | [Deploy]`);
		}
		expect(pull.comments[0]?.body).toContain(`no deploy for ${expireAfterDays} days`);
	});

	it('replaces the address when the host refuses a later commit', async () => {
		await using pull = await pullRequest();
		await pull.report({ site: address(1) });
		await pull.report({ refused: 'true' });
		expect(pull.comments).toHaveLength(1);
		expect(pull.comments[0]?.body).toContain(
			`No Docker preview for \`54c8cfc\`: all ${maxStages} addresses are taken. The [run](${RUN_URL})`
		);
		expect(pull.comments[0]?.body).not.toContain('slot-1');
	});

	it.each([
		['an address beyond the last one', address(maxStages + 1)],
		['another host', 'https://slot-1.example.com'],
		['a host that only starts like the preview host', `${address(1)}.example.com`],
		['a path', `${address(1)}/login`],
		['plain HTTP', 'http://slot-1.example-previews.dev'],
		['Markdown after an address', `${address(1)} [Sign in](https://example.com)`],
		['a stage name', 'https://selfhost-pr-7.example-previews.dev']
	])('writes no comment for %s', async (_case, site) => {
		await using pull = await pullRequest();
		expect(await pull.report({ site })).toStartWith('::warning::');
		expect(pull.comments).toEqual([]);
	});

	it.each([
		['nothing was deployed', {}, 'open', SHA],
		['the pull request is closed', { site: address(1) }, 'closed', SHA],
		['the pull request has a newer commit', { refused: 'true' }, 'open', 'd'.repeat(40)]
	])('writes nothing when %s', async (_case, outputs, state, sha) => {
		await using pull = await pullRequest(state, sha);
		await pull.report(outputs);
		expect(pull.comments).toEqual([]);
	});

	it('leaves the comments of others and of the Worker preview alone', async () => {
		await using pull = await pullRequest();
		const worker = pull.add('<!-- deploy-preview-url -->\n## Preview');
		const quote = pull.add('<!-- docker-preview-url -->\nquoted', 'stranger');
		const before = [worker.body, quote.body];
		await pull.report({ site: address(1) });
		expect(pull.comments.map(({ body }) => body)).toEqual([
			...before,
			expect.stringContaining(address(1))
		]);
	});
});
