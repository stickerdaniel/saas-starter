import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ALCHEMY_CLI, ENTRY_ENV, INFRA_ROOT } from './deploy.ts';
import { convexProjectId, required } from './inputs.ts';
import { CLOUDFLARE_API, isRecord, STATE_READ_ENV, stateJson } from './probe.ts';
import {
	connectEngine,
	engineObjects,
	engineTime,
	lastChange,
	pruneEngine,
	pullRequestStages,
	removeObject,
	stageObjects,
	type HostObject
} from './preview-host.ts';
import { PRODUCT, STACK_NAME } from './product.ts';
import { cloudflareWorker, hostPullRequest, resolveStage, sharedHostWeb } from './stage.ts';
import { dockerInfra } from './targets/docker.ts';

const CONVEX_API = 'https://api.convex.dev/v1';
const PULL_REQUEST_NUMBER = /^[1-9]\d{0,9}$/;
const DAYS = /^\d{1,4}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const RECORDED_STAGE = new RegExp(`^${STACK_NAME}/pr-([1-9]\\d{0,9})/?$`);
const REQUEST_TIMEOUT_MS = 20_000;
const SWEEPS = 5;
const SWEEP_INTERVAL_MS = 2_000;

export interface CleanupDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly pullRequestOpen: (number: number) => Promise<boolean>;
	readonly stateList: (path: string) => Promise<readonly string[]>;
	readonly readState: (path: string) => Promise<unknown>;
	readonly destroy: (stage: string) => Promise<number>;
	readonly workerStatus: (name: string) => Promise<number>;
	readonly convexDeployments: () => Promise<unknown>;
	readonly connectEngine: (name: string, endpoint: string) => void;
	readonly engineObjects: (endpoint: string) => readonly HostObject[];
	readonly engineTime: (endpoint: string) => number;
	readonly removeObject: (endpoint: string, object: HostObject) => void;
	readonly pruneEngine: (endpoint: string) => number;
	readonly sleep: (ms: number) => Promise<void>;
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

function expiryDays(value: string | undefined): number {
	if (value === undefined) return PRODUCT.preview.expireAfterDays;
	if (!DAYS.test(value))
		throw new Error('--expire-after-days must be a whole number of days from 0 to 9999.');
	return Number(value);
}

async function recordedEntries(deps: CleanupDeps): Promise<readonly string[]> {
	const roots = await deps.stateList('');
	return roots.some((entry) => entry.trim() === `${STACK_NAME}/`) ? deps.stateList(STACK_NAME) : [];
}

const recordedStages = async (deps: CleanupDeps) =>
	recordedPullRequests(await recordedEntries(deps));

const recordedNames = async (deps: CleanupDeps) =>
	(await recordedEntries(deps)).map((entry) =>
		entry.trim().replace(/\/$/, '').replace(`${STACK_NAME}/`, '')
	);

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

const listed = (objects: readonly HostObject[]) =>
	objects.map(({ kind, name }) => `${kind} ${name}`).join(', ');

async function cleanHostStage(name: string, retire: boolean, deps: CleanupDeps): Promise<number> {
	const stage = resolveStage(name, deps.env, (_kind, url) => url);
	const web = sharedHostWeb(stage);
	if (!web) throw new Error(`Stage ${name} is no stage of a preview host.`);
	if (!retire) {
		if (stage.pullRequest === null)
			throw new Error(`Stage ${name} belongs to no pull request: pass --retire to destroy it.`);
		if (await deps.pullRequestOpen(stage.pullRequest)) {
			deps.log(`Pull request ${stage.pullRequest} is open; stage ${name} stays.`);
			return 0;
		}
	}
	const recorded = (await recordedNames(deps)).includes(name);
	if (recorded) {
		deps.connectEngine(dockerInfra(stage, web).engine.name, web.endpoint);
		const exit = await deps.destroy(name);
		if (exit !== 0) {
			deps.log(`alchemy destroy --stage ${name} exited with ${exit}.`);
			return exit;
		}
	}
	const present = () => stageObjects(deps.engineObjects(web.endpoint), name);
	const found = present();
	for (const { kind, name: object, changedAt } of found)
		deps.log(`Removing ${kind} ${object}${changedAt ? `, last changed ${changedAt}` : ''}.`);
	let left = found;
	for (let sweep = 0; left.length > 0 && sweep < SWEEPS; sweep++) {
		if (sweep > 0) await deps.sleep(SWEEP_INTERVAL_MS);
		for (const object of left) deps.removeObject(web.endpoint, object);
		left = present();
	}
	const missed = recorded ? found.filter(({ kind }) => kind !== 'image') : [];
	const failures = [
		left.length > 0 && `the engine still lists ${listed(left)}`,
		recorded && (await recordedNames(deps)).includes(name) && `state of ${name} is still recorded`,
		missed.length > 0 && `alchemy destroy reported success and left ${listed(missed)}`
	].filter((failure): failure is string => failure !== false);
	if (failures.length > 0) {
		deps.log(`Cleanup of stage ${name} failed: ${failures.join('; ')}.`);
		return 1;
	}
	deps.log(`Stage ${name} is clean: no object on the engine, no recorded state.`);
	return 0;
}

async function cleanHost(
	retire: boolean,
	expireAfterDays: number,
	deps: CleanupDeps
): Promise<number> {
	const endpoint = required(deps.env, 'DEPLOY_DOCKER_ENDPOINT');
	const objects = deps.engineObjects(endpoint);
	const expiresBefore = deps.engineTime(endpoint) - expireAfterDays * DAY_MS;
	const stages = [...new Set([...(await recordedNames(deps)), ...pullRequestStages(objects)])]
		.flatMap((name) => {
			const number = hostPullRequest(name);
			return number === undefined ? [] : [{ name, number }];
		})
		.sort((a, b) => a.number - b.number);
	deps.log(`Preview host stages: ${stages.map(({ name }) => name).join(', ') || 'none'}.`);
	let exit = 0;
	for (const { name } of stages) {
		const changed = lastChange(objects, name);
		const expired = changed !== undefined && changed <= expiresBefore;
		if (expired)
			deps.log(
				`Stage ${name} expired: last changed ${new Date(changed).toISOString()}, limit ${expireAfterDays} days.`
			);
		const result = await cleanHostStage(name, retire || expired, deps).catch((error: unknown) => {
			deps.log(`Stage ${name}: ${error instanceof Error ? error.message : String(error)}`);
			return 1;
		});
		exit ||= result;
	}
	const pruned = deps.pruneEngine(endpoint);
	if (pruned !== 0) deps.log(`The prune of images and build cache exited with ${pruned}.`);
	return exit || pruned;
}

export async function cleanup(args: readonly string[], deps: CleanupDeps): Promise<number> {
	const { positionals, values } = parseArgs({
		args: [...args],
		options: {
			'pull-request': { type: 'string' },
			stage: { type: 'string' },
			retire: { type: 'boolean', default: false },
			'expire-after-days': { type: 'string' }
		},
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
	if (command === 'host') {
		const expireAfterDays = expiryDays(values['expire-after-days']);
		if (values.stage === undefined) return cleanHost(values.retire, expireAfterDays, deps);
		if (values['expire-after-days'] !== undefined)
			throw new Error('--expire-after-days applies to every stage: pass it without --stage.');
		return cleanHostStage(values.stage, values.retire, deps);
	}
	throw new Error('Pass stages, destroy or host.');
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
	connectEngine,
	engineObjects,
	engineTime,
	removeObject,
	pruneEngine,
	sleep: (ms) => Bun.sleep(ms),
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
