import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import {
	evaluate,
	github,
	newestRuns,
	pages,
	passed,
	readHead,
	repository,
	type WorkflowRun
} from '../scripts/required-checks.ts';
import {
	ensureStateStore,
	recordedEntries,
	stageState,
	stateList,
	type StateList
} from './alchemy-cli.ts';
import { REPO_ROOT } from './app.ts';
import { isRecord } from './probe.ts';
import { STACK_NAME, type Hosting } from './product.ts';
import { entry } from './sequence.ts';
import { stageHosting } from './stage.ts';

const STAGE = 'prod';
const STAGING = 'staging';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';
const CLEANUP_WORKFLOW = '.github/workflows/preview-cleanup.yml';
const COMMIT = /^[0-9a-f]{40}$/;
const TYPED_COMMIT = /^[0-9a-f]{7,40}$/;
const MIGRATION = /(^|\/)migrations\/|migration\.impl\.ts$/i;
const TEST = /\.test\.ts$|(^|\/)__tests__\//;
const RECORDS_READ = 30;
const RECORD_WRITER = 'github-actions[bot]';

export class Refusal extends Error {}

export interface LiveRelease {
	readonly web: string;
	readonly functions: string | undefined;
}

const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);

function commitOf(value: unknown, source: string): string {
	if (typeof value !== 'string' || !COMMIT.test(value))
		throw new Error(`The stack state names no commit in ${source}.`);
	return value;
}

export function liveRelease(
	state: unknown,
	stage: string,
	hosting: Partial<Hosting>
): LiveRelease | undefined {
	const output = entry(state, 'output', stage);
	if (output === undefined) throw new Error(`The stack state of ${stage} has no output entry.`);
	if (output === null) return undefined;
	const web = commitOf(field(output, 'sha'), `${stage}/output`);
	if (hosting.backend === undefined) return { web, functions: undefined };
	const row = entry(state, 'AfterPush', stage);
	if (!isRecord(row)) throw new Error(`The stack state of ${stage} has no AfterPush entry.`);
	const functions = field(field(field(row, 'props'), 'env'), 'RELEASE_COMMIT');
	return {
		web,
		functions: functions === undefined ? undefined : commitOf(functions, `${stage}/AfterPush`)
	};
}

export async function readLiveRelease(
	stage: string,
	list: StateList,
	read: (stage: string) => Promise<unknown>
): Promise<LiveRelease | undefined> {
	const recorded = (await recordedEntries(list)).map((name) => name.trim());
	if (!recorded.includes(`${STACK_NAME}/${stage}/`)) return undefined;
	return liveRelease(await read(stage), stage, stageHosting(stage));
}

export const recordedRelease = (env: NodeJS.ProcessEnv, stage: string) =>
	readLiveRelease(stage, stateList(env), (name) => stageState(env, name));

export const liveCommits = (live: LiveRelease | undefined): string[] =>
	live ? [...new Set([live.web, live.functions ?? live.web])] : [];

export type Contains = (commit: string, ancestor: string) => boolean | Promise<boolean>;

export async function missingLiveCommit(
	candidate: string,
	live: LiveRelease | undefined,
	contains: Contains
): Promise<string | undefined> {
	for (const commit of liveCommits(live))
		if (!(await contains(candidate, commit)))
			return `${candidate} does not contain ${commit}, ${commit === live?.web ? 'which is live' : 'whose Convex functions are live'}. A promotion goes forward only.`;
	return undefined;
}

export interface History {
	readonly resolve: (typed: string) => string | undefined;
	readonly contains: (commit: string, ancestor: string) => boolean;
	readonly mainLine: () => readonly string[];
	readonly commitsAfter: (
		commit: string,
		live: readonly string[],
		firstParent?: boolean
	) => readonly string[];
	readonly addedFiles: (from: string, to: string) => readonly string[];
	readonly firstParent: (commit: string) => string | undefined;
	readonly landed: (excluded: string | undefined) => readonly Landed[];
}

export interface Landed {
	readonly sha: string;
	readonly at: number;
}

export function gitHistory(cwd: string, main = 'HEAD'): History {
	const git = (...args: readonly string[]) =>
		execFileSync('git', args, {
			cwd,
			encoding: 'utf8',
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe']
		});
	const lines = (...args: readonly string[]) =>
		git(...args)
			.split('\n')
			.filter(Boolean);
	const status = (error: unknown) => (isRecord(error) ? error.status : undefined);
	const contains = (commit: string, ancestor: string) => {
		try {
			git('merge-base', '--is-ancestor', ancestor, commit);
			return true;
		} catch (error) {
			if (status(error) === 1) return false;
			throw error;
		}
	};
	return {
		resolve: (typed) => {
			let commit: string;
			try {
				commit = git('rev-parse', '--verify', '--quiet', `${typed}^{commit}`).trim();
			} catch {
				return undefined;
			}
			return contains(main, commit) ? commit : undefined;
		},
		contains,
		mainLine: () => lines('rev-list', '--first-parent', main),
		commitsAfter: (commit, live, firstParent = false) =>
			lines(
				'rev-list',
				...(firstParent ? ['--first-parent'] : []),
				commit,
				...live.map((each) => `^${each}`)
			),
		addedFiles: (from, to) =>
			lines('diff', '--no-renames', '--name-only', '--diff-filter=A', from, to),
		firstParent: (commit) => lines('log', '-1', '--format=%P', commit)[0]?.split(' ')[0],
		landed: (excluded) => {
			const known = excluded ? [`^${excluded}`] : [];
			return lines('log', '--first-parent', '--reverse', '--format=%H %ct %P', main, ...known)
				.map((line) => line.split(' ') as [string, string, ...string[]])
				.filter(
					([sha, , before, ...merged]) =>
						merged.length === 0 ||
						lines('rev-list', '--no-merges', sha, `^${before}`, ...known).length > 0
				)
				.map(([sha, seconds]) => ({ sha, at: Number(seconds) * 1000 }));
		}
	};
}

interface DeploymentRecord {
	readonly id: number;
	readonly sha: string;
	readonly creator: { readonly login: string } | null;
}

const recordsPath = (environment: string) =>
	`/repos/${repository()}/deployments?environment=${environment}`;

const written = (records: readonly DeploymentRecord[]) =>
	records.filter(({ creator }) => creator?.login === RECORD_WRITER).toSorted((a, b) => b.id - a.id);

async function reached(record: DeploymentRecord): Promise<boolean> {
	const statuses = await pages(
		`/repos/${repository()}/deployments/${record.id}/statuses`,
		(page: Array<{ state: string }>) => page
	);
	return statuses.some(({ state }) => state === 'success');
}

const stagingRecords = async (filter = '') =>
	written(
		await github<DeploymentRecord[]>(`${recordsPath(STAGING)}&per_page=${RECORDS_READ}${filter}`)
	);

const allRecords = async (environment: string) =>
	written(await pages(recordsPath(environment), (page: DeploymentRecord[]) => page));

export async function lastPromotion(): Promise<string | undefined> {
	for (const record of await allRecords('production')) if (await reached(record)) return record.sha;
	return undefined;
}

export const firstOnStaging = async (): Promise<string | undefined> =>
	(await allRecords(STAGING)).at(-1)?.sha;

async function stagingFromTheTip(history: History): Promise<DeploymentRecord[]> {
	const place = new Map(history.mainLine().map((sha, index) => [sha, index]));
	return (await stagingRecords())
		.filter(({ sha }) => place.has(sha))
		.toSorted((a, b) => place.get(a.sha)! - place.get(b.sha)!);
}

async function newestOnStaging(history: History): Promise<string> {
	for (const record of await stagingFromTheTip(history))
		if (await reached(record)) return record.sha;
	throw new Refusal('No commit is on staging yet.');
}

interface Unproved {
	readonly reason: string;
	readonly rerun: boolean;
}

const names = (runs: readonly WorkflowRun[]) => runs.map((run) => run.name).join(', ');

async function stagingGap(commit: string): Promise<Unproved | undefined> {
	const records = await stagingRecords(`&sha=${commit}`);
	const served = await Promise.all(records.map(reached));
	if (!served.includes(true)) return { reason: `${commit} never reached staging.`, rerun: false };
	const runs = newestRuns(
		await pages(
			`/repos/${repository()}/actions/runs?head_sha=${commit}&event=push`,
			(page: { workflow_runs: WorkflowRun[] }) => page.workflow_runs
		)
	);
	const running = runs.filter((run) => run.status !== 'completed');
	if (running.length > 0)
		return { reason: `${commit} still runs: ${names(running)}.`, rerun: false };
	const failed = runs.filter((run) => !passed(run));
	if (failed.length > 0)
		return { reason: `${commit} did not pass: ${names(failed)}.`, rerun: true };
	if (!runs.some((run) => run.path === DEPLOY_WORKFLOW))
		return { reason: `${commit} has no Deploy run on main.`, rerun: false };
	return undefined;
}

async function provedOnStaging(
	commit: string,
	live: LiveRelease | undefined,
	history: History
): Promise<void> {
	const gap = await stagingGap(commit);
	if (!gap) return;
	const hints = [gap.reason];
	let instead: string | undefined;
	const tried = new Set([commit]);
	for (const { sha } of await stagingFromTheTip(history)) {
		if (tried.has(sha) || !history.contains(sha, commit)) continue;
		tried.add(sha);
		if (await missingLiveCommit(sha, live, history.contains)) continue;
		if (await stagingGap(sha)) continue;
		instead = sha;
		break;
	}
	hints.push(
		instead
			? `Promote ${instead}: it is the newest commit that contains this one and passed on staging.`
			: 'No commit on staging that contains this one has passed yet.'
	);
	if (gap.rerun) hints.push('Or rerun its failed and cancelled workflows, then start a new run.');
	throw new Refusal(hints.join(' '));
}

async function provedByPullRequest(
	commit: string,
	live: LiveRelease | undefined,
	history: History,
	previewTests: boolean
): Promise<void> {
	const line = new Set(history.mainLine());
	const unfinished = history
		.commitsAfter(commit, liveCommits(live))
		.filter((each) => line.has(each));
	if (unfinished.length > 0)
		throw new Refusal(
			`${commit} brings ${unfinished.length} commit(s) of main that are not live, such as ${unfinished[0]}, and never ran on staging itself. Promote the commit of the fix below the merge of main, or a commit of main.`
		);
	const head = await readHead(commit);
	const runs = head.runs.filter(({ path }) => path !== CLEANUP_WORKFLOW);
	const { state, description } = evaluate({ ...head, runs }, { previewTests, now: Date.now() });
	if (state !== 'success')
		throw new Refusal(`${commit} came in through a merge commit. ${description}.`);
}

export interface Request {
	readonly typed: string;
	readonly attempt: number;
	readonly previewTests: boolean;
}

export async function promotable(
	{ typed, attempt, previewTests }: Request,
	live: LiveRelease | undefined,
	history: History
): Promise<string> {
	if (typed === '' && attempt > 1)
		throw new Refusal(
			'A rerun without a commit can take another commit than the first attempt. Start a new run of Promote.'
		);
	if (typed !== '' && !TYPED_COMMIT.test(typed))
		throw new Refusal('The commit must be a SHA of 7 to 40 lowercase hex characters.');
	const wanted = typed || (await newestOnStaging(history));
	const commit = history.resolve(wanted);
	if (!commit)
		throw new Refusal(
			`${wanted} is not on main. A squash merge puts a new commit on main: promote that one. An urgent fix keeps its own commit only with "Create a merge commit".`
		);
	const stale = await missingLiveCommit(commit, live, history.contains);
	if (stale) throw new Refusal(stale);
	if (history.mainLine().includes(commit)) await provedOnStaging(commit, live, history);
	else await provedByPullRequest(commit, live, history, previewTests);
	return commit;
}

interface PullRequest {
	readonly number: number;
	readonly title: string;
	readonly html_url: string;
	readonly merged_at: string | null;
	readonly base: { readonly repo: { readonly full_name: string } };
}

export const mergedPullRequests = async (commit: string) =>
	(await github<PullRequest[]>(`/repos/${repository()}/commits/${commit}/pulls`)).filter(
		(pull) => pull.merged_at !== null
	);

async function pullRequestsOf(commits: readonly string[]): Promise<PullRequest[]> {
	const found = new Map<string, PullRequest>();
	for (const commit of commits)
		for (const pull of await mergedPullRequests(commit)) found.set(pull.html_url, pull);
	return [...found.values()];
}

export async function summary(
	commit: string,
	live: LiveRelease | undefined,
	history: History
): Promise<string> {
	const base = liveCommits(live);
	const pulls = live ? await pullRequestsOf(history.commitsAfter(commit, [live.web], true)) : [];
	const migrations = live
		? history
				.addedFiles(live.web, commit)
				.filter((file) => MIGRATION.test(file) && !TEST.test(file))
		: [];
	const list = (title: string, items: readonly string[]) =>
		items.length > 0 ? ['', `### ${title}`, '', ...items.map((item) => `- ${item}`)] : [];
	return [
		'## Promotion',
		'',
		'| | Commit |',
		'| - | - |',
		`| Live web app | ${live?.web ?? 'none, this is the first deploy'} |`,
		...(base.length > 1 ? [`| Live Convex functions | ${live?.functions} |`] : []),
		`| New | ${commit} |`,
		...list(
			'Pull requests',
			pulls.map(({ number, title, html_url }) => `[#${number}](${html_url}) ${title}`)
		),
		...list(
			'New migration files',
			migrations.map((file) => `\`${file}\``)
		),
		''
	].join('\n');
}

export const comparisonBases = (
	commit: string,
	live: LiveRelease | undefined,
	hosting: Partial<Hosting>
) => (hosting.backend === undefined ? [] : liveCommits(live).filter((each) => each !== commit));

export function uncomparedCommit(
	commit: string,
	live: LiveRelease | undefined,
	hosting: Partial<Hosting>,
	compared: string
): string | undefined {
	const known = new Set(compared.split(' '));
	const missing = comparisonBases(commit, live, hosting).find((base) => !known.has(base));
	return (
		missing &&
		`${missing} went live after this run compared the Convex functions. Start a new run of Promote.`
	);
}

export const gateOutputs = (commit: string, bases: readonly string[]) =>
	`sha=${commit}\ncompat=${bases.join(' ') || 'none'}\n`;

async function gate(env: NodeJS.ProcessEnv): Promise<void> {
	const history = gitHistory(REPO_ROOT);
	await ensureStateStore(env);
	const live = await recordedRelease(env, STAGE);
	if (live && live.functions === undefined && stageHosting(STAGE).backend !== undefined)
		console.log('The stack state names no commit for the live functions yet.');
	const commit = await promotable(
		{
			typed: (env.COMMIT ?? '').trim(),
			attempt: Number(env.GITHUB_RUN_ATTEMPT ?? '1'),
			previewTests: env.PREVIEW_TESTS === 'true'
		},
		live,
		history
	);
	const text = await summary(commit, live, history);
	console.log(`${commit} may go live.`);
	if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
	if (env.GITHUB_OUTPUT)
		appendFileSync(
			env.GITHUB_OUTPUT,
			gateOutputs(commit, comparisonBases(commit, live, stageHosting(STAGE)))
		);
}

if (import.meta.main) {
	process.exitCode = await gate(process.env).then(
		() => 0,
		(error: unknown) => {
			const message = error instanceof Error ? error.message : String(error);
			console.log(`::error::${message}`);
			if (error instanceof Refusal && process.env.GITHUB_STEP_SUMMARY)
				appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Not promoted\n\n${message}\n`);
			return 1;
		}
	);
}
