import { spawnSync } from 'node:child_process';
import { dockerHost } from './infra-revision.ts';
import { required } from './inputs.ts';

export const MIGRATED = 'db metadata version up to date';

export interface ReadyDeps {
	readonly docker: (args: readonly string[]) => { readonly ok: boolean; readonly output: string };
	readonly reachable: (url: string) => Promise<boolean>;
	readonly sleep: (ms: number) => Promise<void>;
	readonly now: () => number;
}

export interface ReadyTarget {
	readonly container: string;
	readonly url: string;
}

export async function waitForBackend(
	target: ReadyTarget,
	deps: ReadyDeps,
	deadlineMs = 180_000,
	intervalMs = 1_000
): Promise<string | undefined> {
	const deadline = deps.now() + deadlineMs;
	const until = async (check: () => boolean | Promise<boolean>) => {
		for (;;) {
			if (await check()) return true;
			if (deps.now() >= deadline) return false;
			await deps.sleep(intervalMs);
		}
	};
	const version = `${new URL('/version', target.url)}`;
	if (
		!(await until(
			() =>
				deps.docker(['exec', target.container, 'curl', '-sf', 'http://localhost:3210/version']).ok
		))
	)
		return `${target.container} never answered /version`;
	const startedAt = deps
		.docker(['inspect', '--format', '{{.State.StartedAt}}', target.container])
		.output.trim();
	if (
		!(await until(() =>
			deps.docker(['logs', '--since', startedAt, target.container]).output.includes(MIGRATED)
		))
	)
		return `${target.container} logged no "${MIGRATED}" since its start at ${startedAt}`;
	if (!(await until(() => deps.reachable(version))))
		return `${version} never answered through the proxy`;
	return undefined;
}

const processDeps = (endpoint: string): ReadyDeps => ({
	docker: (args) => {
		const result = spawnSync('docker', ['-H', dockerHost(endpoint), ...args], {
			encoding: 'utf8'
		});
		return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
	},
	reachable: async (url) => {
		try {
			return (await fetch(url, { signal: AbortSignal.timeout(5_000) })).ok;
		} catch {
			return false;
		}
	},
	sleep: (ms) => Bun.sleep(ms),
	now: Date.now
});

if (import.meta.main) {
	const env = process.env;
	const failure = await waitForBackend(
		{ container: required(env, 'BACKEND_CONTAINER'), url: required(env, 'BACKEND_URL') },
		processDeps(required(env, 'BACKEND_ENDPOINT'))
	);
	if (failure) {
		console.error(failure);
		process.exitCode = 1;
	} else console.log(`${env.BACKEND_CONTAINER} is ready.`);
}
