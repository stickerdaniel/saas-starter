import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { WorkflowRun } from '../scripts/required-checks.ts';
import { STACK_NAME } from './product.ts';
import {
	comparisonBases,
	gateOutputs,
	gitHistory,
	liveRelease,
	promotable,
	readLiveRelease,
	Refusal,
	summary,
	uncomparedCommit,
	type History,
	type LiveRelease
} from './promotion.ts';
import answers from './tests/fixtures/promotion-answers.json';
import { removeTempDirs, tempDir } from './tests/temp-dirs.ts';

const HOSTING = { web: 'cloudflare', backend: 'cloud' } as const;
const REPOSITORY = 'owner/repo';
const HOUR = 3_600_000;

let cwd: string;
let clock = Date.UTC(2026, 11, 29);
const git = (...args: string[]) =>
	execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: {
			PATH: process.env.PATH,
			HOME: cwd,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_AUTHOR_NAME: 'a',
			GIT_AUTHOR_EMAIL: 'a@example.test',
			GIT_COMMITTER_NAME: 'a',
			GIT_COMMITTER_EMAIL: 'a@example.test',
			GIT_AUTHOR_DATE: new Date(clock).toISOString(),
			GIT_COMMITTER_DATE: new Date(clock).toISOString()
		}
	}).trim();

function commit(file: string, text = file): string {
	clock += HOUR;
	execFileSync('mkdir', ['-p', path.dirname(path.join(cwd, file))]);
	writeFileSync(path.join(cwd, file), text);
	git('add', '.');
	git('commit', '-qm', file);
	return git('rev-parse', 'HEAD');
}

const merge = (branch: string) => {
	clock += HOUR;
	git('merge', '-q', '--no-ff', '-m', `Merge ${branch}`, branch);
	return git('rev-parse', 'HEAD');
};

/** main: older, live, unfinished, merged, next. fix leaves live, takes in main, and is merged. */
let line: Record<
	'older' | 'live' | 'unfinished' | 'fix' | 'fixHead' | 'merged' | 'next' | 'unmerged',
	string
>;
let history: History;

beforeAll(async () => {
	cwd = await tempDir('promotion-');
	git('init', '-q', '-b', 'main');
	const older = commit('older');
	const live = commit('live');
	git('switch', '-qc', 'fix');
	const fix = commit('fix');
	git('switch', '-q', 'main');
	const unfinished = commit('packages/backend/confect/migrations/fill.ts');
	git('switch', '-q', 'fix');
	const fixHead = merge('main');
	git('switch', '-q', 'main');
	const merged = merge('fix');
	const next = commit('next');
	git('switch', '-qc', 'open', live);
	const unmerged = commit('unmerged');
	git('switch', '-q', 'main');
	line = { older, live, unfinished, fix, fixHead, merged, next, unmerged };
	history = gitHistory(cwd);
});
afterAll(removeTempDirs);

interface Head {
	runs: Array<(typeof answers.pullRequestHead.runs)[number]>;
	checkRuns: typeof answers.pullRequestHead.checkRuns;
	statuses: typeof answers.pullRequestHead.statuses;
}

let github: {
	staging: Array<{ sha: string; statuses: string[]; by?: string }>;
	pushRuns: Map<string, readonly object[]>;
	heads: Map<string, Head>;
	pulls: Map<string, readonly object[]>;
};
let restore: () => void;

function answer(url: URL): unknown {
	const route = url.pathname.replace(`/repos/${REPOSITORY}/`, '');
	const query = url.searchParams;
	if (route === 'deployments') {
		if (query.get('environment') !== 'staging') throw new Error(`Unexpected ${url.href}`);
		return github.staging
			.map(({ sha, by = 'github-actions[bot]' }, id) => ({ id, sha, creator: { login: by } }))
			.filter(({ sha }) => query.get('sha') === null || sha === query.get('sha'));
	}
	const record = /^deployments\/(\d+)\/statuses$/.exec(route)?.[1];
	if (record !== undefined)
		return github.staging[Number(record)]!.statuses.map((state) => ({ state }));
	if (route === 'actions/runs') {
		const sha = query.get('head_sha')!;
		const runs = [...(github.pushRuns.get(sha) ?? []), ...(github.heads.get(sha)?.runs ?? [])];
		const event = query.get('event');
		return {
			workflow_runs: runs.filter((run) => !event || (run as { event: string }).event === event)
		};
	}
	const [, sha, part] = /^commits\/(\w+)\/([\w-]+)$/.exec(route) ?? [];
	if (sha === undefined) throw new Error(`Unexpected ${url.href}`);
	if (part === 'check-runs') return { check_runs: github.heads.get(sha)?.checkRuns ?? [] };
	if (part === 'status') return { statuses: github.heads.get(sha)?.statuses ?? [] };
	return github.pulls.get(sha) ?? [];
}

beforeEach(() => {
	const saved = {
		GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
		GH_TOKEN: process.env.GH_TOKEN
	};
	Object.assign(process.env, { GITHUB_REPOSITORY: REPOSITORY, GH_TOKEN: 'token' });
	const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (input: string) => {
		const url = new URL(input);
		const page = Number(url.searchParams.get('page') ?? '1');
		const size = Number(url.searchParams.get('per_page') ?? '30');
		const slice = (items: readonly unknown[]) => items.slice((page - 1) * size, page * size);
		const body = answer(url);
		return Response.json(
			Array.isArray(body)
				? slice(body)
				: Object.fromEntries(
						Object.entries(body as Record<string, unknown[]>).map(([key, items]) => [
							key,
							slice(items)
						])
					)
		);
	}) as unknown as typeof fetch);
	restore = () => {
		fetched.mockRestore();
		for (const [name, value] of Object.entries(saved))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
	};
	const green = answers.tested.runs;
	github = {
		staging: [line.live, line.unfinished, line.merged, line.next].map((sha) => ({
			sha,
			statuses: ['success']
		})),
		pushRuns: new Map(
			[line.older, line.live, line.unfinished, line.merged, line.next].map((sha) => [sha, green])
		),
		heads: new Map([line.fix, line.fixHead].map((sha) => [sha, { ...answers.pullRequestHead }])),
		pulls: new Map()
	};
});
afterEach(() => restore());

const at = (web: string, functions = web): LiveRelease => ({ web, functions });

const promote = (
	typed: string,
	live: LiveRelease | undefined = at(line.live),
	attempt = 1,
	previewTests = true
) => promotable({ typed, attempt, previewTests }, live, history);

async function refusal(...args: Parameters<typeof promote>): Promise<string> {
	const outcome = await promote(...args).catch((error: unknown) => error);
	if (!(outcome instanceof Refusal)) throw new Error(`No refusal: ${String(outcome)}`);
	return outcome.message;
}

const runsWith = (name: string, change: Partial<WorkflowRun>) =>
	answers.tested.runs.map((run) => (run.name === name ? { ...run, ...change } : run));

describe('the commit against the live release', () => {
	it('accepts a newer commit and the live commit itself', async () => {
		expect(await promote(line.next)).toBe(line.next);
		expect(await promote(line.live)).toBe(line.live);
		expect(await promote(line.next.slice(0, 9))).toBe(line.next);
	});

	it('refuses an older one', async () => {
		github.staging.push({ sha: line.older, statuses: ['success'] });
		expect(await refusal(line.older)).toContain(`does not contain ${line.live}`);
	});

	it('refuses a commit of main without the fix that is live', async () => {
		expect(await refusal(line.unfinished, at(line.fix))).toContain(line.fix);
		expect(await promote(line.merged, at(line.fix))).toBe(line.merged);
	});

	it('refuses an unmerged one, and names the merge that keeps a fix commit', async () => {
		expect(await refusal(line.unmerged)).toContain('Create a merge commit');
		expect(await refusal('f'.repeat(40))).toContain('is not on main');
	});

	it('refuses a branch name', async () => {
		expect(await refusal('main')).toContain('7 to 40');
	});

	it('refuses a commit older than functions that a stopped promotion left live', async () => {
		const stopped = at(line.live, line.merged);
		expect(await refusal(line.unfinished, stopped)).toContain(
			`${line.merged}, whose Convex functions are live`
		);
		expect(await promote(line.merged, stopped)).toBe(line.merged);
		expect(await promote(line.next, stopped)).toBe(line.next);
	});
});

describe('a commit of the main line', () => {
	it.each([
		['red', { conclusion: 'failure' }, 'did not pass: Tests'],
		['cancelled', { conclusion: 'cancelled' }, 'did not pass: Tests'],
		['still running', { status: 'in_progress', conclusion: null }, 'still runs: Tests']
	] as const)('is refused while a check is %s', async (_case, change, reason) => {
		github.pushRuns.set(line.next, runsWith('Tests', change));
		expect(await refusal(line.next)).toContain(reason);
	});

	it('is refused with a green Deploy that deployed nothing (run 52571796488)', async () => {
		const { runs, deployRun, deployments } = answers.superseded;
		expect(runs.find((run) => run.id === deployRun)?.conclusion).toBe('success');
		github.pushRuns.set(
			line.unfinished,
			runs.map((run) => ({ ...run, conclusion: 'success' }))
		);
		github.staging = [...deployments, { sha: line.next, statuses: ['success'] }];
		const message = await refusal(line.unfinished);
		expect(message).toContain('never reached staging');
		expect(message).toContain(`Promote ${line.next}`);
		expect(message).not.toContain('rerun');
	});

	it('is accepted after a later record turned its own inactive', async () => {
		github.staging = [{ sha: line.next, statuses: ['inactive', 'success', 'in_progress'] }];
		expect(await promote(line.next)).toBe(line.next);
	});

	it('is refused with a record whose Deploy run is red', async () => {
		github.pushRuns.set(line.next, runsWith('Deploy', { conclusion: 'failure' }));
		expect(await refusal(line.next)).toContain('did not pass: Deploy');
	});

	it('is refused with a deployment that another writer recorded', async () => {
		github.staging = [{ sha: line.next, statuses: ['success'], by: 'octocat' }];
		expect(await refusal(line.next)).toContain('never reached staging');
	});

	it('is refused with a record of a failed audit alone', async () => {
		github.staging = [{ sha: line.next, statuses: ['failure'] }];
		expect(await refusal(line.next)).toContain('never reached staging');
	});

	it('names the newest tested commit also after a late record of an older one', async () => {
		github.pushRuns.set(line.unfinished, answers.superseded.runs);
		github.staging.push({ sha: line.merged, statuses: ['success'] });
		expect(await refusal(line.unfinished)).toContain(`Promote ${line.next}`);
	});

	it('names the newest tested commit that contains it, and the rerun', async () => {
		github.pushRuns.set(line.unfinished, answers.superseded.runs);
		github.pushRuns.set(line.next, runsWith('Tests', { conclusion: 'cancelled' }));
		const message = await refusal(line.unfinished);
		expect(message).toContain(`Promote ${line.merged}`);
		expect(message).toContain('Or rerun');
	});
});

describe('a commit that came in through a merge commit', () => {
	it('is accepted on the checks of its pull request', async () => {
		expect(await promote(line.fix)).toBe(line.fix);
	});

	it('is refused when it has taken in main', async () => {
		expect(await refusal(line.fixHead)).toContain(line.unfinished);
	});

	it('is accepted on top of functions that a stopped promotion left live', async () => {
		git('switch', '-qc', 'second-fix', line.unfinished);
		const second = commit('second-fix');
		git('switch', '-q', 'main');
		merge('second-fix');
		github.heads.set(second, { ...answers.pullRequestHead });
		expect(await promote(second, at(line.live, line.unfinished))).toBe(second);
	});

	it('is refused when the only Deploy run of its commit was skipped', async () => {
		const { runs, checkRuns, statuses } = answers.pullRequestHead;
		const deploys = runs.filter((run) => run.path.endsWith('/deploy.yml'));
		const skipped = deploys.filter((run) => run.event === 'pull_request_target');
		expect(skipped.map((run) => run.conclusion)).toEqual(['skipped']);
		const suites = deploys.filter((run) => !skipped.includes(run)).map((run) => run.check_suite_id);
		github.heads.set(line.fix, {
			runs: runs.filter((run) => !suites.includes(run.check_suite_id)),
			checkRuns: checkRuns.filter((check) => !suites.includes(check.check_suite.id)),
			statuses: statuses.filter(({ context }) => context === 'required')
		});
		expect(await refusal(line.fix)).toContain('Waiting for: E2E Tests, Lighthouse');
	});
});

describe('an empty field', () => {
	it('takes the newest commit whose staging deploy succeeded', async () => {
		github.staging = [
			{ sha: line.live, statuses: ['success'] },
			{ sha: line.merged, statuses: ['inactive', 'success'] },
			{ sha: line.next, statuses: ['failure'] }
		];
		expect(await promote('')).toBe(line.merged);
	});

	it('takes the commit furthest along main, also after a late record of an older one', async () => {
		github.staging = [
			{ sha: line.next, statuses: ['success'] },
			{ sha: line.merged, statuses: ['success'] }
		];
		expect(await promote('')).toBe(line.next);
	});

	it('is refused on a rerun, where a typed commit stays allowed', async () => {
		expect(await refusal('', at(line.live), 2)).toContain('Start a new run');
		expect(await promote(line.next, at(line.live), 2)).toBe(line.next);
	});

	it('is refused before the first staging deploy', async () => {
		github.staging = [];
		expect(await refusal('')).toContain('No commit is on staging yet');
	});
});

describe('the first deploy', () => {
	it('takes a tested commit of the main line only', async () => {
		expect(
			await promotable({ typed: line.next, attempt: 1, previewTests: true }, undefined, history)
		).toBe(line.next);
		await expect(
			promotable({ typed: line.fix, attempt: 1, previewTests: true }, undefined, history)
		).rejects.toBeInstanceOf(Refusal);
	});
});

describe('the live release in the stack state', () => {
	const [WEB, FUNCTIONS] = ['a'.repeat(40), 'b'.repeat(40)];
	const state = (output: unknown, env?: Record<string, unknown>) => ({
		[`${STACK_NAME}/prod/output`]: output,
		...(env && { [`${STACK_NAME}/prod/AfterPush`]: { status: 'updating', props: { env } } })
	});
	const read = (value: unknown, hosting: Parameters<typeof liveRelease>[2] = HOSTING) =>
		liveRelease(value, 'prod', hosting);

	it('names the commits of the web app and of the functions', () => {
		expect(read(state({ sha: WEB }, { RELEASE_COMMIT: FUNCTIONS }))).toEqual({
			web: WEB,
			functions: FUNCTIONS
		});
	});

	it('is empty before the first successful deploy, whatever AfterPush names', () => {
		expect(read(state(null, { RELEASE_COMMIT: FUNCTIONS }))).toBeUndefined();
	});

	it('knows the web commit alone after a deploy that recorded no functions commit', () => {
		expect(read(state({ sha: WEB }, {}))).toEqual({ web: WEB, functions: undefined });
	});

	it('needs no AfterPush entry in a project without Convex', () => {
		expect(read(state({ sha: WEB }), { web: 'docker' })).toEqual({
			web: WEB,
			functions: undefined
		});
	});

	it.each([
		['no output entry', {}],
		['an output without a commit', state({ siteUrl: 'https://app.example.test' }, {})],
		['no AfterPush entry', state({ sha: WEB })],
		['a masked functions commit', state({ sha: WEB }, { RELEASE_COMMIT: '***' })]
	])('stops on %s', (_case, value) => {
		expect(() => read(value)).toThrow('stack state');
	});
});

describe('reading the stack state', () => {
	const listing =
		(answers: Readonly<Record<string, readonly string[]>>) =>
		async (statePath: string): Promise<readonly string[]> => {
			const found = answers[statePath];
			if (!found) throw new Error(`alchemy state ls ${statePath} exited with 1.`);
			return found;
		};
	const unread = async () => {
		throw new Error('alchemy state read exited with 1.');
	};

	it.each([
		['the store is empty', { '': [] }],
		[
			'only other stages are recorded',
			{ '': [`${STACK_NAME}/`], [STACK_NAME]: [`${STACK_NAME}/staging/`] }
		]
	])('finds a first deploy when %s', async (_case, listed) => {
		expect(await readLiveRelease('prod', listing(listed), unread)).toBeUndefined();
	});

	it.each([
		['the store', {}],
		['the stack', { '': [`${STACK_NAME}/`] }],
		['the stage', { '': [`${STACK_NAME}/`], [STACK_NAME]: [`${STACK_NAME}/prod/`] }]
	])('stops when %s is unreadable', async (_case, listed) => {
		await expect(readLiveRelease('prod', listing(listed), unread)).rejects.toThrow('exited with 1');
	});
});

describe('the comparison of the Convex functions', () => {
	const [A, B, C] = ['a', 'b', 'c'].map((digit) => digit.repeat(40)) as [string, string, string];

	it('covers every live commit once and leaves out the candidate', () => {
		expect(comparisonBases(C, at(A), HOSTING)).toEqual([A]);
		expect(comparisonBases(C, at(A, B), HOSTING)).toEqual([A, B]);
		expect(comparisonBases(C, at(A, C), HOSTING)).toEqual([A]);
		expect(comparisonBases(C, at(C), HOSTING)).toEqual([]);
		expect(comparisonBases(C, undefined, HOSTING)).toEqual([]);
		expect(comparisonBases(C, at(A), { web: 'docker' })).toEqual([]);
	});

	it('names a commit that went live after the comparison', () => {
		const later = (live: LiveRelease | undefined, compared: string, hosting = HOSTING) =>
			uncomparedCommit(C, live, hosting, compared);
		expect(later(at(A), A)).toBeUndefined();
		expect(later(at(A, C), A)).toBeUndefined();
		expect(later(at(C), A)).toBeUndefined();
		expect(later(at(B), A)).toContain(B);
		expect(later(at(A, B), A)).toContain(B);
		expect(later(at(A), '')).toContain(A);
		expect(later(undefined, 'none')).toBeUndefined();
		expect(uncomparedCommit(C, at(B), { web: 'docker' }, 'none')).toBeUndefined();
	});

	it('says so when nothing is left to compare', () => {
		expect(gateOutputs(C, [A, B])).toBe(`sha=${C}\ncompat=${A} ${B}\n`);
		expect(gateOutputs(C, [])).toBe(`sha=${C}\ncompat=none\n`);
	});
});

describe('the summary', () => {
	it('names both commits, the merged pull requests between them and new migration files', async () => {
		const pull = (number: number, merged = true) => ({
			number,
			title: `Change ${number}`,
			html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
			merged_at: merged ? '2026-12-29T17:42:32Z' : null
		});
		github.pulls.set(line.live, [pull(1)]);
		github.pulls.set(line.unfinished, [pull(2), pull(9, false)]);
		github.pulls.set(line.merged, [pull(3)]);
		const text = await summary(line.merged, at(line.live, line.unfinished), history);
		for (const each of [line.live, line.unfinished, line.merged]) expect(text).toContain(each);
		expect([...text.matchAll(/\[#(\d+)\]/g)].map((match) => match[1])).toEqual(['3', '2']);
		expect(text).toContain('`packages/backend/confect/migrations/fill.ts`');
	});
});
