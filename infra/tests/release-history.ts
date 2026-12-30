import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { tempDir } from './temp-dirs.ts';

export const HOUR = 3_600_000;
export const REPOSITORY = 'owner/repo';

/** A repository on `main` whose every commit is one hour younger than the one before it. */
export async function gitRepository(prefix: string) {
	const cwd = await tempDir(prefix);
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
	git('init', '-q', '-b', 'main');
	return {
		cwd,
		git,
		now: () => clock,
		commit(file: string, text = file): string {
			clock += HOUR;
			const target = path.join(cwd, file);
			mkdirSync(path.dirname(target), { recursive: true });
			writeFileSync(target, text);
			git('add', '.');
			git('commit', '-qm', file);
			return git('rev-parse', 'HEAD');
		},
		merge(branch: string): string {
			clock += HOUR;
			git('merge', '-q', '--no-ff', '-m', `Merge ${branch}`, branch);
			return git('rev-parse', 'HEAD');
		}
	};
}

export type GitRepository = Awaited<ReturnType<typeof gitRepository>>;

/** Answers `fetch` with pages of the given lists, as the GitHub API does. Returns the way back. */
export function answerGithub(answer: (url: URL, init: RequestInit) => unknown): () => void {
	const saved = {
		GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
		GH_TOKEN: process.env.GH_TOKEN
	};
	Object.assign(process.env, { GITHUB_REPOSITORY: REPOSITORY, GH_TOKEN: 'token' });
	const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (
		input: string,
		init: RequestInit = {}
	) => {
		const url = new URL(input);
		const page = Number(url.searchParams.get('page') ?? '1');
		const size = Number(url.searchParams.get('per_page') ?? '30');
		const slice = (value: unknown) =>
			Array.isArray(value) ? value.slice((page - 1) * size, page * size) : value;
		const body = answer(url, init);
		if (body instanceof Response) return body;
		return Response.json(
			Array.isArray(body)
				? slice(body)
				: Object.fromEntries(
						Object.entries(body as object).map(([key, value]) => [key, slice(value)])
					)
		);
	}) as unknown as typeof fetch);
	return () => {
		fetched.mockRestore();
		for (const [name, value] of Object.entries(saved))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
	};
}
