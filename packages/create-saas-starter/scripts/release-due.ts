import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_TEMPLATE_SHA } from '../src/options.js';

export const MARKER = '<!-- create-saas-starter-release-due -->';
export const PRIORITY_LABEL = 'priority: P1';
export const STALE_DAYS = 7;
const TITLE = 'Release create-saas-starter';
const DAY_MS = 86_400_000;

export interface ReleaseState {
	readonly pinFormat: unknown;
	readonly mainFormat: unknown;
	readonly mainVersion: string;
	readonly npmVersions: readonly string[] | null;
	readonly publishedVersion: string | null;
	readonly firstCommitAfterPromotionAt: Date | null;
	readonly now: Date;
}

export type Verdict =
	| { readonly due: false }
	| { readonly due: true; readonly priority: boolean; readonly reasons: readonly string[] };

export function releaseDue(state: ReleaseState): Verdict {
	const reasons: string[] = [];
	const versions = [...(state.npmVersions ?? []), state.publishedVersion];
	if (!versions.includes(state.mainVersion)) {
		reasons.push(
			state.npmVersions === null
				? `The npm registry did not answer, so create-saas-starter ${state.mainVersion} is unconfirmed on npm.`
				: `npm has no create-saas-starter ${state.mainVersion}, the version on main.`
		);
	}
	const priority = state.mainFormat !== state.pinFormat;
	if (priority) {
		reasons.push(
			`main has templateSetupVersion ${String(state.mainFormat)}, and the default template revision ${DEFAULT_TEMPLATE_SHA} has ${String(state.pinFormat)}.`
		);
	}
	const since = state.firstCommitAfterPromotionAt;
	if (since && state.now.getTime() - since.getTime() > STALE_DAYS * DAY_MS) {
		reasons.push(
			`main has commits since ${since.toISOString().slice(0, 10)} that the default template revision ${DEFAULT_TEMPLATE_SHA} lacks.`
		);
	}
	return reasons.length ? { due: true, priority, reasons } : { due: false };
}

export interface Issue {
	readonly number: number;
	readonly body: string | null;
	readonly labels: ReadonlyArray<{ readonly name: string }>;
}

export type IssueAction =
	| { readonly kind: 'create'; readonly body: string; readonly labels: readonly string[] }
	| {
			readonly kind: 'update';
			readonly number: number;
			readonly body: string;
			readonly addLabel?: string;
			readonly removeLabel?: string;
	  }
	| { readonly kind: 'close'; readonly number: number };

export function issueBody(reasons: readonly string[]): string {
	return [
		MARKER,
		'A create-saas-starter release is due:',
		'',
		...reasons.map((reason) => `- ${reason}`),
		'',
		'A PR with a fragment in `packages/create-saas-starter/changelog.d` promotes `DEFAULT_TEMPLATE_SHA`. Merging the release PR from `release/create-saas-starter` then publishes it. The create-saas-starter workflow closes this issue once none of these reasons holds.'
	].join('\n');
}

export function reconcile(verdict: Verdict, open: readonly Issue[]): IssueAction[] {
	const ours = open
		.filter((issue) => issue.body?.startsWith(MARKER))
		.toSorted((a, b) => a.number - b.number);
	if (!verdict.due) return ours.map(({ number }) => ({ kind: 'close', number }));
	const body = issueBody(verdict.reasons);
	const [kept, ...extra] = ours;
	const closes = extra.map(({ number }): IssueAction => ({ kind: 'close', number }));
	if (!kept)
		return [{ kind: 'create', body, labels: verdict.priority ? [PRIORITY_LABEL] : [] }, ...closes];
	const labelled = kept.labels.some(({ name }) => name === PRIORITY_LABEL);
	return [
		{
			kind: 'update',
			number: kept.number,
			body,
			...(verdict.priority && !labelled ? { addLabel: PRIORITY_LABEL } : {}),
			...(!verdict.priority && labelled ? { removeLabel: PRIORITY_LABEL } : {})
		},
		...closes
	];
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const formatAt = (revision: string): unknown =>
	(JSON.parse(git('show', `${revision}:package.json`)) as { templateSetupVersion?: unknown })
		.templateSetupVersion;

async function npmVersions(): Promise<string[] | null> {
	try {
		const response = await fetch('https://registry.npmjs.org/create-saas-starter', {
			signal: AbortSignal.timeout(30_000)
		});
		if (!response.ok) return null;
		return Object.keys(((await response.json()) as { versions: Record<string, unknown> }).versions);
	} catch {
		return null;
	}
}

async function github(method: string, route: string, body?: unknown): Promise<unknown> {
	const response = await fetch(
		`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${route}`,
		{
			method,
			headers: {
				Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
				Accept: 'application/vnd.github+json',
				'X-GitHub-Api-Version': '2022-11-28'
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(30_000)
		}
	);
	if (response.status === 404 && method === 'DELETE') return undefined;
	if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status}`);
	return response.status === 204 ? undefined : response.json();
}

async function apply(action: IssueAction): Promise<void> {
	if (action.kind === 'create') {
		const { number } = (await github('POST', '/issues', {
			title: TITLE,
			body: action.body,
			labels: action.labels
		})) as Issue;
		console.log(`Opened issue #${number}.`);
		return;
	}
	if (action.kind === 'close') {
		await github('PATCH', `/issues/${action.number}`, {
			state: 'closed',
			state_reason: 'completed'
		});
		console.log(`Closed issue #${action.number}.`);
		return;
	}
	await github('PATCH', `/issues/${action.number}`, { body: action.body });
	if (action.addLabel)
		await github('POST', `/issues/${action.number}/labels`, { labels: [action.addLabel] });
	if (action.removeLabel)
		await github(
			'DELETE',
			`/issues/${action.number}/labels/${encodeURIComponent(action.removeLabel)}`
		);
	console.log(`Updated issue #${action.number}.`);
}

if (import.meta.main) {
	const manifest = path.join(import.meta.dirname, '..', 'package.json');
	const promotion = git(
		'log',
		'-1',
		'--format=%H',
		'-G',
		'DEFAULT_TEMPLATE_SHA = ',
		'--',
		'packages/create-saas-starter/src/options.ts'
	);
	const firstAfter = git('log', '--reverse', '--format=%cI', `${promotion}..HEAD`).split('\n')[0];
	const verdict = releaseDue({
		pinFormat: formatAt(DEFAULT_TEMPLATE_SHA),
		mainFormat: formatAt('HEAD'),
		mainVersion: (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version,
		npmVersions: await npmVersions(),
		publishedVersion: process.env.PUBLISHED_VERSION || null,
		firstCommitAfterPromotionAt: firstAfter ? new Date(firstAfter) : null,
		now: new Date()
	});
	console.log(verdict.due ? verdict.reasons.join('\n') : 'No create-saas-starter release is due.');
	const open = (await github(
		'GET',
		'/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100'
	)) as Issue[];
	for (const action of reconcile(verdict, open)) await apply(action);
}
