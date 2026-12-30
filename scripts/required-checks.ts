export const REQUIRED_CONTEXT = 'required';
export const OWN_WORKFLOW = '.github/workflows/required-checks.yml';
const ADVISORY_WORKFLOW = '.github/workflows/docker-preview.yml';

type Conclusion =
	| 'success'
	| 'failure'
	| 'neutral'
	| 'cancelled'
	| 'skipped'
	| 'timed_out'
	| 'action_required'
	| 'stale'
	| 'startup_failure'
	| null;

export interface WorkflowRun {
	id: number;
	name: string;
	path: string;
	status: string;
	conclusion: Conclusion;
	created_at: string;
	updated_at: string;
	check_suite_id: number;
}

export interface CheckRun {
	id: number;
	name: string;
	status: string;
	conclusion: Conclusion;
	completed_at: string | null;
	app: { slug: string } | null;
	check_suite: { id: number } | null;
}

export interface CommitStatus {
	context: string;
	state: 'error' | 'failure' | 'pending' | 'success';
	description?: string | null;
	updated_at: string;
}

export interface HeadChecks {
	runs: WorkflowRun[];
	checkRuns: CheckRun[];
	statuses: CommitStatus[];
}

export interface Verdict {
	state: 'success' | 'pending' | 'failure';
	description: string;
	unsettled?: true;
}

export interface Context {
	previewTests: boolean;
	now: number;
}

export const PREVIEW_STATUSES = ['E2E Tests', 'Lighthouse'] as const;

export const ALWAYS_REPORTED_JOBS = [
	'Lint & Format',
	'Knip',
	'Type Check',
	'Secret Scan',
	'Unit Tests',
	'Upstream Report Tests',
	'Regression Guard Verdict',
	'Windows Process Lifecycle',
	'PR Title',
	'English PR Metadata',
	'check-bot-coauthors'
] as const;

const PASSED: ReadonlySet<Conclusion> = new Set(['success', 'neutral', 'skipped']);
const ACTIONS = 'github-actions';
const CODEQL_RUN = 'dynamic/github-code-scanning/codeql';
const DESCRIPTION_LIMIT = 140;
const REPLACEMENT_LISTED_WITHIN_MS = 60_000;
const READ_AGAIN_AFTER_MS = 15_000;

function newest<T>(items: readonly T[], key: (item: T) => string, after: (a: T, b: T) => boolean) {
	const kept = new Map<string, T>();
	for (const item of items) {
		const current = kept.get(key(item));
		if (current === undefined || after(item, current)) kept.set(key(item), item);
	}
	return [...kept.values()];
}

const skipped = (run: WorkflowRun) => run.conclusion === 'skipped';

const startedAfter = (a: WorkflowRun, b: WorkflowRun) =>
	a.created_at === b.created_at ? a.id > b.id : a.created_at > b.created_at;

export const newestRuns = (runs: readonly WorkflowRun[]) =>
	newest(
		runs.filter((run) => run.path !== OWN_WORKFLOW && run.path !== ADVISORY_WORKFLOW),
		(run) => run.path,
		(a, b) => (skipped(a) === skipped(b) ? startedAfter(a, b) : skipped(b))
	);

export const passed = (run: WorkflowRun) => PASSED.has(run.conclusion);

function describe(label: string, names: readonly string[]): string {
	const text = `${label}: ${[...new Set(names)].join(', ')}`;
	return text.length <= DESCRIPTION_LIMIT ? text : `${text.slice(0, DESCRIPTION_LIMIT - 1)}…`;
}

export function evaluate(head: HeadChecks, { previewTests, now }: Context): Verdict {
	const failed: string[] = [];
	const waiting: string[] = [];
	const replaceable: string[] = [];
	const mayBeReplaced = (conclusion: Conclusion, endedAt: string | null) =>
		conclusion === 'cancelled' &&
		endedAt !== null &&
		now - Date.parse(endedAt) < REPLACEMENT_LISTED_WITHIN_MS;

	const runs = newestRuns(head.runs);
	const current = new Map(runs.map((run) => [run.check_suite_id, run]));

	const checks = newest(
		head.checkRuns.filter(
			(check) => check.app?.slug !== ACTIONS || current.has(check.check_suite?.id ?? -1)
		),
		(check) =>
			check.app?.slug === ACTIONS
				? `${check.check_suite!.id}/${check.name}`
				: `${check.app?.slug}/${check.name}`,
		(a, b) => a.id > b.id
	);
	const namedSuites = new Set<number>();
	for (const check of checks) {
		const actions = check.app?.slug === ACTIONS;
		if (check.status !== 'completed') {
			if (!actions) waiting.push(check.name);
		} else if (!PASSED.has(check.conclusion)) {
			const cancelled = actions && mayBeReplaced(check.conclusion, check.completed_at);
			(cancelled ? replaceable : failed).push(check.name);
			if (actions) namedSuites.add(check.check_suite!.id);
		}
	}
	for (const run of runs) {
		if (run.status !== 'completed') waiting.push(run.name);
		else if (!PASSED.has(run.conclusion) && !namedSuites.has(run.check_suite_id))
			(mayBeReplaced(run.conclusion, run.updated_at) ? replaceable : failed).push(run.name);
	}

	const statuses = head.statuses.filter((status) => status.context !== REQUIRED_CONTEXT);
	for (const status of statuses) {
		if (status.state === 'failure' || status.state === 'error') failed.push(status.context);
		else if (status.state === 'pending') waiting.push(status.context);
	}

	const reported = new Set(statuses.map((status) => status.context));
	const checked = new Set(checks.map((check) => `${check.app?.slug}/${check.name}`));
	const expected = [
		...ALWAYS_REPORTED_JOBS.map((name) => ({
			name,
			present: checked.has(`${ACTIONS}/${name}`),
			applies: true
		})),
		...PREVIEW_STATUSES.map((name) => ({
			name,
			present: reported.has(name),
			applies: previewTests
		})),
		{
			name: 'CodeQL',
			present: checked.has('github-advanced-security/CodeQL'),
			applies: runs.some((run) => run.path.startsWith(CODEQL_RUN))
		}
	];
	for (const check of expected) if (check.applies && !check.present) waiting.push(check.name);

	if (failed.length > 0) return { state: 'failure', description: describe('Failed', failed) };
	if (replaceable.length > 0)
		return {
			state: 'pending',
			description: describe('Waiting for', [...replaceable, ...waiting]),
			unsettled: true
		};
	if (waiting.length > 0)
		return { state: 'pending', description: describe('Waiting for', waiting) };
	return { state: 'success', description: 'Every check on this commit passed' };
}

interface PullRequest {
	head: { sha: string };
}

function environment(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set`);
	return value;
}

export const repository = () => environment('GITHUB_REPOSITORY');

export async function github<T>(path: string, init: RequestInit = {}): Promise<T> {
	const response = await fetch(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}${path}`, {
		...init,
		headers: {
			accept: 'application/vnd.github+json',
			authorization: `Bearer ${environment('GH_TOKEN')}`,
			'x-github-api-version': '2022-11-28',
			...init.headers
		}
	});
	if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status}`);
	return (response.status === 204 ? undefined : await response.json()) as T;
}

export async function pages<Page, T>(path: string, pick: (page: Page) => T[]): Promise<T[]> {
	const items: T[] = [];
	const separator = path.includes('?') ? '&' : '?';
	for (let page = 1; ; page += 1) {
		const batch = pick(await github<Page>(`${path}${separator}per_page=100&page=${page}`));
		items.push(...batch);
		if (batch.length < 100) return items;
	}
}

const commitStatuses = (sha: string) =>
	pages(
		`/repos/${repository()}/commits/${sha}/status`,
		(page: { statuses: CommitStatus[] }) => page.statuses
	);

async function reportedSince(sha: string, since: string): Promise<boolean> {
	const statuses = await commitStatuses(sha);
	return (
		statuses.some((status) => status.context === REQUIRED_CONTEXT) &&
		statuses.some((status) => status.context !== REQUIRED_CONTEXT && status.updated_at >= since)
	);
}

export async function readHead(sha: string): Promise<HeadChecks & { previous?: CommitStatus }> {
	const [runs, checkRuns, statuses] = await Promise.all([
		pages(
			`/repos/${repository()}/actions/runs?head_sha=${sha}`,
			(page: { workflow_runs: WorkflowRun[] }) => page.workflow_runs
		),
		pages(
			`/repos/${repository()}/commits/${sha}/check-runs?filter=all`,
			(page: { check_runs: CheckRun[] }) => page.check_runs
		),
		commitStatuses(sha)
	]);
	return {
		runs,
		checkRuns,
		statuses,
		previous: statuses.find((status) => status.context === REQUIRED_CONTEXT)
	};
}

export async function report(sha: string): Promise<void> {
	for (;;) {
		const head = await readHead(sha);
		const { unsettled, ...verdict } = evaluate(head, {
			previewTests: environment('PREVIEW_TESTS') === 'true',
			now: Date.now()
		});
		console.log(`${sha}: ${verdict.state}, ${verdict.description}`);
		if (head.previous?.state !== verdict.state || head.previous.description !== verdict.description)
			await github(`/repos/${repository()}/statuses/${sha}`, {
				method: 'POST',
				body: JSON.stringify({
					context: REQUIRED_CONTEXT,
					...verdict,
					target_url: `${environment('GITHUB_SERVER_URL')}/${repository()}/actions/runs/${environment('GITHUB_RUN_ID')}`
				})
			});
		if (!unsettled) return;
		await new Promise((resolve) => setTimeout(resolve, READ_AGAIN_AFTER_MS));
	}
}

async function dispatch(sha: string): Promise<void> {
	await github(`/repos/${repository()}/actions/workflows/required-checks.yml/dispatches`, {
		method: 'POST',
		body: JSON.stringify({ ref: environment('DEFAULT_BRANCH'), inputs: { sha } })
	});
}

async function main(): Promise<void> {
	const sha = environment('HEAD_SHA');
	const pulls = await pages(
		`/repos/${repository()}/pulls?state=open`,
		(page: PullRequest[]) => page
	);
	if (process.env.SWEEP !== 'true') {
		if (pulls.some((pull) => pull.head.sha === sha)) return report(sha);
		console.log(`${sha} is the head of no open pull request`);
		return;
	}
	for (const head of new Set(pulls.map((pull) => pull.head.sha))) {
		if (head !== sha && !(await reportedSince(head, environment('SWEEP_SINCE')))) continue;
		console.log(`${head}: evaluating again`);
		await dispatch(head);
	}
}

if (import.meta.main) await main();
