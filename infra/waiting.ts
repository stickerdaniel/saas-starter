import { github, pages, repository } from '../scripts/required-checks.ts';
import { REPO_ROOT } from './app.ts';
import {
	firstOnStaging,
	gitHistory,
	lastPromotion,
	mergedPullRequests,
	type History,
	type Landed
} from './promotion.ts';

const TITLE = 'Merged changes wait for production';
const REPORTER = 'github-actions[bot]';
const DEFAULT_HOURS = 24;
const HOUR = 3_600_000;
const LISTED = 50;

interface Issue {
	readonly number: number;
	readonly title: string;
	readonly body: string | null;
	readonly pull_request?: object;
}

interface WaitingCommit extends Landed {
	readonly pulls: readonly number[];
}

export function limitInHours(typed: string): number {
	if (typed === '') return DEFAULT_HOURS;
	if (!/^\d+(\.\d+)?$/.test(typed)) throw new Error(`The number of hours is "${typed}".`);
	return Number(typed);
}

const send = <T>(method: 'POST' | 'PATCH', path: string, body: object) =>
	github<T>(`/repos/${repository()}/issues${path}`, { method, body: JSON.stringify(body) });

const openReports = async () =>
	(
		await pages(
			`/repos/${repository()}/issues?state=open&creator=${encodeURIComponent(REPORTER)}`,
			(page: Issue[]) => page
		)
	).filter((issue) => issue.title === TITLE && !issue.pull_request);

async function withPullRequests(commits: readonly Landed[]): Promise<WaitingCommit[]> {
	const found: WaitingCommit[] = [];
	for (const commit of commits)
		found.push({
			...commit,
			pulls: (await mergedPullRequests(commit.sha))
				.filter(({ base }) => base.repo.full_name === repository())
				.map(({ number }) => number)
		});
	return found;
}

async function merger(commits: readonly WaitingCommit[]): Promise<string | undefined> {
	for (const pull of commits.flatMap(({ pulls }) => pulls)) {
		const { merged_by: user } = await github<{
			merged_by: { login: string; type: string } | null;
		}>(`/repos/${repository()}/pulls/${pull}`);
		if (user?.type === 'User') return user.login;
	}
	return undefined;
}

function describe(
	commits: readonly WaitingCommit[],
	total: number,
	live: string | undefined,
	hours: number
): string {
	const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com';
	const button = `${server}/${repository()}/actions/workflows/promote.yml`;
	return [
		`The oldest commit below has waited on \`main\` for more than ${hours} hours.`,
		live ? `The last promotion put ${live} live.` : 'No promotion is recorded yet.',
		'',
		...commits.map(
			({ sha, at, pulls }) =>
				`- ${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC: ${pulls.map((pull) => `#${pull}`).join(', ') || 'no pull request'}, ${sha}`
		),
		...(total > commits.length ? [`- ${total - commits.length} newer commits`] : []),
		'',
		`Check staging, then start [Promote](${button}). An empty field takes the commit on staging. The issue closes once no commit waits longer than the limit.`
	].join('\n');
}

export async function reportWaiting(
	history: Pick<History, 'firstParent' | 'landed'>,
	hours: number,
	now: number
): Promise<string> {
	const live = await lastPromotion();
	const start = live ?? (await firstOnStaging());
	if (!start) return 'No deploy to staging or production is recorded yet.';
	const waiting = history.landed(live ?? history.firstParent(start));
	const reports = await openReports();
	const oldest = waiting[0];
	if (!oldest || now - oldest.at <= hours * HOUR) {
		for (const { number } of reports)
			await send('PATCH', `/${number}`, { state: 'closed', state_reason: 'completed' });
		return `${waiting.length} commits wait, none longer than ${hours} hours.`;
	}
	const listed = await withPullRequests(waiting.slice(0, LISTED));
	const body = describe(listed, waiting.length, live, hours);
	const [report] = reports;
	if (report) {
		if (report.body !== body) await send('PATCH', `/${report.number}`, { body });
		return `${waiting.length} commits wait, see #${report.number}.`;
	}
	const assignee = await merger(listed);
	const { number } = await send<Issue>('POST', '', { title: TITLE, body });
	if (assignee) await send('POST', `/${number}/assignees`, { assignees: [assignee] });
	return `${waiting.length} commits wait, opened #${number}.`;
}

if (import.meta.main) {
	process.exitCode = await reportWaiting(
		gitHistory(REPO_ROOT),
		limitInHours((process.env.HOURS ?? '').trim()),
		Date.now()
	).then(
		(text) => {
			console.log(text);
			return 0;
		},
		(error: unknown) => {
			console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
			return 1;
		}
	);
}
