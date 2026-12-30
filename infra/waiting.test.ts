import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { gitHistory, type History } from './promotion.ts';
import {
	answerGithub,
	gitRepository,
	HOUR,
	REPOSITORY,
	type GitRepository
} from './tests/release-history.ts';
import { removeTempDirs } from './tests/temp-dirs.ts';
import { limitInHours, reportWaiting } from './waiting.ts';

const TITLE = 'Merged changes wait for production';
const BOT = 'github-actions[bot]';

/** main: root, live, unfinished, merged, next. fix leaves live and comes in with merged. */
let line: Record<'root' | 'live' | 'unfinished' | 'fix' | 'merged' | 'next', string>;
let repo: GitRepository;
let history: History;

beforeAll(async () => {
	repo = await gitRepository('waiting-');
	const root = repo.commit('root');
	const live = repo.commit('live');
	repo.git('switch', '-qc', 'fix');
	const fix = repo.commit('fix');
	repo.git('switch', '-q', 'main');
	const unfinished = repo.commit('unfinished');
	const merged = repo.merge('fix');
	const next = repo.commit('next');
	line = { root, live, unfinished, fix, merged, next };
	history = gitHistory(repo.cwd);
});
afterAll(removeTempDirs);

interface Deployment {
	readonly environment: 'staging' | 'production';
	readonly sha: string;
	readonly statuses: readonly string[];
	readonly by: string;
}

interface Issue {
	number: number;
	title: string;
	body: string;
	state: string;
	assignees: string[];
}

let github: {
	records: Deployment[];
	issues: Issue[];
	pulls: Map<string, number>;
	original: string | undefined;
	mergers: Map<number, { login: string; type: string }>;
	broken: RegExp | undefined;
};
let writes: string[];
let restore: () => void;

const record = (
	environment: Deployment['environment'],
	sha: string,
	statuses: readonly string[] = ['success'],
	by = BOT
): Deployment => ({ environment, sha, statuses, by });

function answer(url: URL, init: RequestInit): unknown {
	const route = url.pathname.replace(`/repos/${REPOSITORY}/`, '');
	const method = init.method ?? 'GET';
	if (github.broken?.test(`${method} ${route}${url.search}`))
		return new Response('{}', { status: 502 });
	const id = Number(/\/(\d+)/.exec(route)?.[1]);
	if (method !== 'GET') {
		writes.push(`${method} ${route}`);
		const sent = JSON.parse(String(init.body)) as Partial<Issue>;
		if (route === 'issues') {
			const issue = { number: 100, state: 'open', assignees: [], ...sent } as unknown as Issue;
			github.issues.push(issue);
			return issue;
		}
		return Object.assign(
			github.issues.find(({ number }) => number === id)!,
			sent
		);
	}
	if (route === 'deployments')
		return github.records
			.map(({ environment, sha, by }, index) => ({
				id: index,
				environment,
				sha,
				creator: { login: by }
			}))
			.filter(({ environment }) => environment === url.searchParams.get('environment'))
			.toReversed();
	if (route.startsWith('deployments/'))
		return github.records[id]!.statuses.map((state) => ({ state }));
	if (route === 'issues') {
		expect(url.searchParams.get('creator')).toBe(BOT);
		return github.issues.filter(({ state }) => state === url.searchParams.get('state'));
	}
	if (route.startsWith('pulls/'))
		return github.original
			? Response.json({ message: 'Not Found' }, { status: 404 })
			: { merged_by: github.mergers.get(id) ?? null };
	const pull = github.pulls.get(/^commits\/(\w+)\/pulls$/.exec(route)?.[1] ?? '');
	return pull === undefined
		? []
		: [
				{
					number: pull,
					merged_at: '2026-12-29T17:42:32Z',
					base: { ref: 'main', repo: { full_name: github.original ?? REPOSITORY } }
				}
			];
}

const PERSON = { login: 'octocat', type: 'User' };

beforeEach(() => {
	writes = [];
	github = {
		records: [record('staging', line.live), record('production', line.live)],
		issues: [],
		pulls: new Map([
			[line.unfinished, 2],
			[line.merged, 3],
			[line.next, 4]
		]),
		original: undefined,
		mergers: new Map([2, 3, 4].map((number) => [number, PERSON])),
		broken: undefined
	};
	restore = answerGithub(answer);
});
afterEach(() => restore());

const openIssue = (body = 'old'): Issue => ({
	number: 7,
	title: TITLE,
	body,
	state: 'open',
	assignees: []
});

/** `next` landed at the clock of the repository, and `unfinished` two hours before it. */
const check = (hoursLater: number, hours = 24) =>
	reportWaiting(history, hours, repo.now() + hoursLater * HOUR);

const listed = (body = github.issues[0]?.body ?? '') =>
	[...body.matchAll(/^- .*?, (\w{40})$/gm)].map((match) => match[1]);

describe('commits that wait for production', () => {
	it('opens one issue with the oldest commit first, its pull request and the button', async () => {
		await check(23);
		expect(github.issues).toHaveLength(1);
		const [issue] = github.issues;
		expect(issue).toMatchObject({ title: TITLE, assignees: ['octocat'] });
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
		expect([...issue!.body.matchAll(/UTC: #(\d+)/g)].map((match) => match[1])).toEqual([
			'2',
			'3',
			'4'
		]);
		expect(issue!.body).toContain(`https://github.com/${REPOSITORY}/actions/workflows/promote.yml`);
	});

	it('stays silent up to the limit', async () => {
		await check(22);
		expect(writes).toEqual([]);
	});

	it('reports at once with a limit of 0 hours', async () => {
		await check(0, 0);
		expect(github.issues).toHaveLength(1);
	});

	it('stays silent while everything is live', async () => {
		github.records.push(record('production', line.next));
		await check(1000);
		expect(writes).toEqual([]);
	});

	it('counts commits that a broken staging deploy never served', async () => {
		github.records.push(record('staging', line.unfinished, ['failure']));
		await check(1000);
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
	});

	it('finds the live commit behind more than a page of failed promotions', async () => {
		github.records = [
			record('staging', line.root),
			record('production', line.live),
			...Array.from({ length: 101 }, () => record('production', line.next, ['failure']))
		];
		await check(1000);
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
	});

	it('leaves out the merge of a fix that is live', async () => {
		github.records.push(record('production', line.fix));
		await check(1000);
		expect(listed()).toEqual([line.unfinished, line.next]);
	});

	it('assigns the first person among the mergers', async () => {
		github.mergers.set(2, { login: 'renovate[bot]', type: 'Bot' });
		github.mergers.set(3, { login: 'hubot-owner', type: 'User' });
		await check(1000);
		expect(github.issues[0]?.assignees).toEqual(['hubot-owner']);
	});
});

describe('a fork on GitHub', () => {
	it('lists commits of the original without its pull requests', async () => {
		github.original = 'upstream/repo';
		await check(1000);
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
		expect(github.issues[0]?.body).not.toContain('#');
		expect(github.issues[0]?.assignees).toEqual([]);
	});
});

describe('the live commit', () => {
	it('is the newest production record that succeeded', async () => {
		github.records.push(
			record('production', line.merged, ['inactive', 'success']),
			record('production', line.next, ['failure'])
		);
		await check(1000);
		expect(listed()).toEqual([line.next]);
	});

	it('comes from the records of Promote alone', async () => {
		github.records.push(record('production', line.next, ['success'], 'vercel[bot]'));
		await check(1000);
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
	});
});

describe('before the first promotion', () => {
	it('counts from the first commit on staging', async () => {
		github.records = [record('staging', line.unfinished), record('staging', line.next)];
		await check(1000);
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
		expect(github.issues[0]?.body).toContain('No promotion is recorded yet');
	});

	it('counts a merge commit that is the first on staging', async () => {
		github.records = [record('staging', line.merged)];
		await check(1000);
		expect(listed()).toEqual([line.merged, line.next]);
	});

	it('counts the root commit of a new project', async () => {
		github.records = [record('staging', line.root)];
		await check(1000);
		expect(listed()[0]).toBe(line.root);
	});

	it('does nothing before the first staging deploy', async () => {
		github.records = [];
		github.issues = [openIssue()];
		await check(1000);
		expect(writes).toEqual([]);
	});
});

describe('an issue that is open', () => {
	it('gets the new list, and stays untouched while the list is the same', async () => {
		github.issues = [openIssue()];
		await check(1000);
		expect(writes).toEqual(['PATCH issues/7']);
		expect(listed()).toEqual([line.unfinished, line.merged, line.next]);
		await check(2000);
		expect(writes).toHaveLength(1);
	});

	it('closes after the promotion', async () => {
		github.issues = [openIssue(), { ...openIssue(), number: 8, title: 'Another report' }];
		github.records.push(record('production', line.next));
		await check(1000);
		expect(github.issues.map(({ state }) => state)).toEqual(['closed', 'open']);
	});

	it('closes when only commits under the limit are left', async () => {
		github.issues = [openIssue()];
		github.records.push(record('production', line.merged));
		await check(23);
		expect(github.issues[0]?.state).toBe('closed');
	});
});

describe('a failed read of GitHub', () => {
	it.each([
		['the production records', /deployments\?environment=production/],
		['the status of a record', /deployments\/\d+\/statuses/],
		['the open issues', /GET issues/],
		['the pull requests of a commit', /commits\/\w+\/pulls/],
		['the merger', /GET pulls/]
	])('stops before any write when %s are unreadable', async (_case, broken) => {
		github.broken = broken;
		await expect(check(1000)).rejects.toThrow('502');
		expect(writes).toEqual([]);
	});

	it('stops before the first promotion when the staging records are unreadable', async () => {
		github.records = [record('staging', line.live)];
		github.broken = /deployments\?environment=staging/;
		await expect(check(1000)).rejects.toThrow('502');
		expect(writes).toEqual([]);
	});

	it('leaves an open issue open', async () => {
		github.issues = [openIssue()];
		github.records.push(record('production', line.next));
		github.broken = /deployments\?environment=production/;
		await expect(check(1000)).rejects.toThrow('502');
		expect(github.issues[0]?.state).toBe('open');
	});
});

describe('the limit', () => {
	it('is 24 hours while the field is empty, and keeps a typed 0', () => {
		expect([limitInHours(''), limitInHours('0'), limitInHours('1.5')]).toEqual([24, 0, 1.5]);
	});

	it.each(['a day', '-1', '1e3'])('refuses %s', (typed) => {
		expect(() => limitInHours(typed)).toThrow(typed);
	});
});
