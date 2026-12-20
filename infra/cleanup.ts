import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ALCHEMY_CLI, ENTRY_ENV, INFRA_ROOT } from './deploy.ts';
import { convexProjectId, required } from './inputs.ts';
import { CLOUDFLARE_API, isRecord, STATE_READ_ENV, stateJson } from './probe.ts';
import { STACK_NAME } from './product.ts';
import { cloudflareWorker, resolveStage } from './stage.ts';

const CONVEX_API = 'https://api.convex.dev/v1';
const PULL_REQUEST_NUMBER = /^[1-9]\d{0,9}$/;
const RECORDED_STAGE = new RegExp(`^${STACK_NAME}/pr-([1-9]\\d{0,9})/?$`);
const REQUEST_TIMEOUT_MS = 20_000;

export interface CleanupDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly pullRequestOpen: (number: number) => Promise<boolean>;
	readonly stateList: (path: string) => Promise<readonly string[]>;
	readonly readState: (path: string) => Promise<unknown>;
	readonly destroy: (stage: string) => Promise<number>;
	readonly workerStatus: (name: string) => Promise<number>;
	readonly convexDeployments: () => Promise<unknown>;
	readonly output: (line: string) => void;
	readonly log: (line: string) => void;
}

const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);

export function recordedPullRequests(entries: readonly string[]): number[] {
	return entries
		.flatMap((entry) => {
			const number = RECORDED_STAGE.exec(entry.trim())?.[1];
			return number === undefined ? [] : [Number(number)];
		})
		.sort((a, b) => a - b);
}

function pullRequestNumber(value: string | undefined): number {
	if (value === undefined || !PULL_REQUEST_NUMBER.test(value))
		throw new Error('--pull-request must be a pull request number.');
	return Number(value);
}

async function recordedStages(deps: CleanupDeps): Promise<number[]> {
	const roots = await deps.stateList('');
	return roots.some((entry) => entry.trim() === `${STACK_NAME}/`)
		? recordedPullRequests(await deps.stateList(STACK_NAME))
		: [];
}

async function destroyStage(number: number, retire: boolean, deps: CleanupDeps): Promise<number> {
	const stage = `pr-${number}`;
	if (!retire && (await deps.pullRequestOpen(number))) {
		deps.log(`Pull request ${number} is open; stage ${stage} stays.`);
		return 0;
	}
	if (!(await recordedStages(deps)).includes(number)) {
		deps.log(`Stage ${stage} has no recorded state; nothing to destroy.`);
		return 0;
	}
	const backend = await deps.readState(`${STACK_NAME}/${stage}/Backend`).catch(() => undefined);
	const deploymentName = field(field(backend, 'attr'), 'deploymentName');
	const { workerName } = cloudflareWorker(resolveStage(stage, deps.env, (_kind, url) => url));
	const exit = await deps.destroy(stage);
	if (exit !== 0) {
		deps.log(`alchemy destroy --stage ${stage} exited with ${exit}.`);
		return exit;
	}
	const deployments = await deps.convexDeployments();
	if (!Array.isArray(deployments)) throw new Error('Convex listed no deployments.');
	const remaining = deployments.filter(
		(deployment: unknown) =>
			field(deployment, 'reference') === stage ||
			(typeof deploymentName === 'string' && field(deployment, 'name') === deploymentName)
	);
	const worker = await deps.workerStatus(workerName);
	const left = (await recordedStages(deps)).includes(number);
	const failures = [
		worker !== 404 && `Worker ${workerName} answered ${worker}`,
		remaining.length > 0 && `Convex still lists ${String(deploymentName ?? stage)}`,
		left && `state of ${stage} is still recorded`
	].filter((failure): failure is string => failure !== false);
	if (failures.length > 0) {
		deps.log(`Stage ${stage} was not destroyed: ${failures.join('; ')}.`);
		return 1;
	}
	deps.log(
		`Stage ${stage} destroyed: Worker ${workerName} answers 404, Convex lists no ${String(deploymentName ?? stage)}.`
	);
	return 0;
}

export async function cleanup(args: readonly string[], deps: CleanupDeps): Promise<number> {
	const { positionals, values } = parseArgs({
		args: [...args],
		options: { 'pull-request': { type: 'string' }, retire: { type: 'boolean', default: false } },
		strict: true,
		allowPositionals: true
	});
	const [command] = positionals;
	if (command === 'stages') {
		deps.output(`numbers=${JSON.stringify(await recordedStages(deps))}`);
		return 0;
	}
	if (command === 'destroy')
		return destroyStage(pullRequestNumber(values['pull-request']), values.retire, deps);
	throw new Error('Pass stages or destroy.');
}

async function alchemy(env: NodeJS.ProcessEnv, args: readonly string[]) {
	const child = Bun.spawn([...ALCHEMY_CLI, ...args], {
		cwd: INFRA_ROOT,
		env: { ...env, ...ENTRY_ENV, ...STATE_READ_ENV },
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'inherit'
	});
	const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	if (code !== 0) throw new Error(`alchemy ${args.slice(0, 2).join(' ')} exited with ${code}.`);
	return stdout;
}

async function getJson(url: string, token: string, service: string): Promise<unknown> {
	const response = await fetch(url, {
		headers: { accept: 'application/json', authorization: `Bearer ${token}` },
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`${service} answered ${response.status} for ${url}.`);
	return response.json();
}

export const processDeps = (env: NodeJS.ProcessEnv): CleanupDeps => ({
	env,
	pullRequestOpen: async (number) => {
		const body = await getJson(
			`https://api.github.com/repos/${required(env, 'GITHUB_REPOSITORY')}/pulls/${number}`,
			required(env, 'GITHUB_TOKEN'),
			'GitHub'
		);
		const state = field(body, 'state');
		if (state !== 'open' && state !== 'closed')
			throw new Error(`GitHub named no state for pull request ${number}.`);
		return state === 'open';
	},
	stateList: async (path) =>
		(await alchemy(env, ['state', 'ls', ...(path ? [path] : [])]))
			.split('\n')
			.filter((line) => line.trim() !== ''),
	readState: async (path) => stateJson(path, await alchemy(env, ['state', 'read', path])),
	destroy: async (stage) =>
		Bun.spawn([...ALCHEMY_CLI, 'destroy', '--stage', stage, '--yes'], {
			cwd: INFRA_ROOT,
			env: { ...env, ...ENTRY_ENV },
			stdio: ['ignore', 'inherit', 'inherit']
		}).exited,
	workerStatus: async (name) => {
		const response = await fetch(
			`${CLOUDFLARE_API}/accounts/${required(env, 'CLOUDFLARE_ACCOUNT_ID')}/workers/scripts/${name}/settings`,
			{
				headers: { authorization: `Bearer ${required(env, 'CLOUDFLARE_API_TOKEN')}` },
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			}
		);
		await response.body?.cancel();
		return response.status;
	},
	convexDeployments: () =>
		getJson(
			`${CONVEX_API}/projects/${convexProjectId(env)}/list_deployments`,
			required(env, 'CONVEX_ACCESS_TOKEN'),
			'Convex'
		),
	output: (line) => {
		console.log(line);
		if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
	},
	log: (line) => console.log(line)
});

if (import.meta.main) {
	process.exitCode = await cleanup(process.argv.slice(2), processDeps(process.env)).catch(
		(error: unknown) => {
			console.error(error instanceof Error ? error.message : String(error));
			return 1;
		}
	);
}
