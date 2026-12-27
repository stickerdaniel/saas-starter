import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { appRuntime, WEB_COMPATIBILITY, type AppStageInput } from './app.ts';
import { DEPLOY_CREDENTIALS } from './credentials.ts';
import { ALCHEMY_CLI, ENTRY_ENV, INFRA_ROOT } from './deploy.ts';
import { PRODUCT, STACK_NAME, type DockerWeb } from './product.ts';
import { dockerHost } from './infra-revision.ts';
import { cloudflareWorker, resolveStage } from './stage.ts';
import { webRuntimeEnv } from './targets/docker.ts';

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

const PLATFORM_BINDINGS = [
	'ASSETS',
	'CF_VERSION_METADATA',
	'PUBLIC_CONVEX_URL',
	'PUBLIC_CONVEX_SITE_URL',
	'__VARLOCK_ENV'
] as const;

const ALCHEMY_BINDINGS = [
	'ALCHEMY_PHASE',
	'ALCHEMY_WORKER_NAME',
	'ALCHEMY_STACK_NAME',
	'ALCHEMY_STAGE',
	'ALCHEMY_CLOUDFLARE_ACCOUNT_ID'
] as const;

const PROBED_CREDENTIALS = [...DEPLOY_CREDENTIALS, 'TOLGEE_API_KEY', 'SENTRY_AUTH_TOKEN'] as const;

const REQUEST_TIMEOUT_MS = 20_000;

const productWeb: DockerWeb = PRODUCT.web;

export const CLOUDFLARE_CHECKS = [
	'version file',
	'version id',
	'landing page',
	'auth health',
	'missing asset',
	'binding names',
	'compatibility flags',
	'graph credentials'
] as const;

export const DOCKER_CHECKS = [
	'version file',
	'landing page',
	'auth health',
	'missing asset',
	'service image',
	'task health',
	'update status',
	'environment names'
] as const;

export type Check = (typeof CLOUDFLARE_CHECKS)[number] | (typeof DOCKER_CHECKS)[number];

const ROUTE_CHECKS = [
	'version file',
	'version id',
	'landing page',
	'auth health'
] as const satisfies readonly Check[];

export interface ServiceState {
	readonly image: string;
	readonly updateState: string | undefined;
	readonly healthyTasks: number;
	readonly environment: readonly string[];
}

export interface Finding {
	readonly check: Check;
	readonly failure: string | undefined;
}

interface SharedOutputs {
	readonly siteUrl: string;
	readonly convexUrl: string;
	readonly convexSiteUrl: string;
}

export type StackOutputs = SharedOutputs &
	(
		| { readonly kind: 'cloudflare'; readonly workerUrl: string }
		| { readonly kind: 'docker'; readonly serviceName: string; readonly image: string }
	);

export interface ProbeDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
	readonly readState: (statePath: string, reveal: boolean) => Promise<unknown>;
	readonly runtimeBindingNames: (
		input: AppStageInput,
		env: Readonly<Record<string, string>>
	) => readonly string[];
	readonly service: (endpoint: string, name: string) => Promise<ServiceState>;
	readonly cloudflareApi: string;
	readonly routeWait: {
		readonly deadlineMs: number;
		readonly intervalMs: number;
		readonly stableMs: number;
	};
	readonly sleep: (ms: number) => Promise<void>;
	readonly now: () => number;
}

function probeArgs(args: readonly string[]) {
	const { values } = parseArgs({
		args: [...args],
		options: {
			stage: { type: 'string' },
			sha: { type: 'string' },
			'tolerate-binding': { type: 'string', multiple: true }
		},
		strict: true,
		allowPositionals: false
	});
	if (!values.stage) throw new Error('--stage is required.');
	if (!values.sha) throw new Error('--sha is required.');
	return {
		stage: values.stage,
		sha: values.sha,
		tolerated: new Set(values['tolerate-binding'] ?? [])
	};
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

function stackOutputs(value: unknown, kind: StackOutputs['kind']): StackOutputs {
	if (!isRecord(value)) throw new Error('The stage has no stack output.');
	const text = (name: string) => {
		const field = value[name];
		if (typeof field !== 'string' || field === '')
			throw new Error(`The stack output has no ${name}.`);
		return field;
	};
	const shared = {
		siteUrl: text('siteUrl'),
		convexUrl: text('convexUrl'),
		convexSiteUrl: text('convexSiteUrl')
	};
	return kind === 'cloudflare'
		? { ...shared, kind, workerUrl: text('workerUrl') }
		: { ...shared, kind, serviceName: text('serviceName'), image: text('image') };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name];
	if (!value) throw new Error(`${name} is required.`);
	return value;
}

const unwrapRedacted = (value: unknown): unknown =>
	isRecord(value) && Object.keys(value).length === 1 && '__redacted__' in value
		? value.__redacted__
		: value;

function serializedGraph(record: unknown): string {
	const props = isRecord(record) ? record.props : undefined;
	const env = isRecord(props) ? props.env : undefined;
	const graph = unwrapRedacted(isRecord(env) ? env.__VARLOCK_ENV : undefined);
	if (typeof graph !== 'string') throw new Error('The Worker state holds no __VARLOCK_ENV.');
	try {
		return JSON.stringify(JSON.parse(graph));
	} catch {
		throw new Error('__VARLOCK_ENV is no JSON graph.');
	}
}

const failures = (problems: ReadonlyArray<string | false>) =>
	problems.filter((problem): problem is string => problem !== false).join('; ') || undefined;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function probe(
	args: readonly string[],
	deps: ProbeDeps
): Promise<{
	readonly outputs: StackOutputs;
	readonly versionId: string | undefined;
	readonly findings: readonly Finding[];
	readonly tolerated: readonly string[];
}> {
	const { stage: name, sha, tolerated } = probeArgs(args);
	let toleratedBound: readonly string[] = [];
	let versionId: string | undefined;
	const stage = resolveStage(name, deps.env, (_kind, platformUrl) => platformUrl);
	const outputs = stackOutputs(
		await deps.readState(`${STACK_NAME}/${name}/output`, false),
		stage.web.kind
	);
	if (outputs.kind === 'docker' && new URL(outputs.siteUrl).origin !== new URL(stage.origin).origin)
		throw new Error(
			`The stack serves ${outputs.siteUrl}, and the stage origin is ${stage.origin}.`
		);
	const origin = outputs.kind === 'cloudflare' ? outputs.workerUrl : stage.origin;

	const { CF_ACCESS_CLIENT_ID: accessId, CF_ACCESS_CLIENT_SECRET: accessSecret } = deps.env;
	const accessHeaders: Record<string, string> =
		outputs.kind === 'cloudflare' && accessId && accessSecret
			? { 'CF-Access-Client-Id': accessId, 'CF-Access-Client-Secret': accessSecret }
			: {};
	const get = (pathname: string, timeoutMs = REQUEST_TIMEOUT_MS) =>
		deps.fetch(new URL(pathname, origin).href, {
			headers: { 'cache-control': 'no-cache', ...accessHeaders },
			redirect: 'manual',
			keepalive: false,
			signal: AbortSignal.timeout(timeoutMs)
		});
	const json = async (pathname: string, timeoutMs?: number) => {
		const response = await get(pathname, timeoutMs);
		if (!response.ok) throw new Error(`${pathname} answered ${response.status}.`);
		return (await response.json()) as unknown;
	};
	const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);

	const compare = async (pathname: string, key: string, expected: string, timeoutMs: number) => {
		const served = field(await json(pathname, timeoutMs), key);
		return served === expected ? undefined : `serves ${String(served)}, expected ${expected}`;
	};

	const workerScript = async (resource: string, timeoutMs = REQUEST_TIMEOUT_MS) => {
		const account = required(deps.env, 'CLOUDFLARE_ACCOUNT_ID');
		const response = await deps.fetch(
			`${deps.cloudflareApi}/accounts/${account}/workers/scripts/${cloudflareWorker(stage).workerName}/${resource}`,
			{
				headers: { authorization: `Bearer ${required(deps.env, 'CLOUDFLARE_API_TOKEN')}` },
				signal: AbortSignal.timeout(timeoutMs)
			}
		);
		if (!response.ok) throw new Error(`Cloudflare answered ${response.status}`);
		return field(await response.json(), 'result');
	};

	const deployedVersion = async (timeoutMs: number) => {
		const deployments = field(await workerScript('deployments', timeoutMs), 'deployments');
		const versions = Array.isArray(deployments) ? field(deployments[0], 'versions') : undefined;
		const version = Array.isArray(versions)
			? versions.find((candidate) => field(candidate, 'percentage') === 100)
			: undefined;
		return field(version, 'version_id');
	};

	let settingsRequest: Promise<unknown> | undefined;
	const workerSettings = () => (settingsRequest ??= workerScript('settings'));

	let serviceRequest: Promise<ServiceState> | undefined;
	const service = () => {
		if (stage.web.kind !== 'docker' || outputs.kind !== 'docker')
			throw new Error(`Stage ${name} has no Docker service.`);
		return (serviceRequest ??= deps.service(stage.web.endpoint, outputs.serviceName));
	};

	const checks: Record<Check, (timeoutMs: number) => Promise<string | undefined>> = {
		'version file': (timeoutMs) => compare('/_app/version.json', 'version', sha, timeoutMs),
		'version id': async (timeoutMs) => {
			const [identity, deployed] = await Promise.all([
				json('/.well-known/e2e-config.json', timeoutMs),
				deployedVersion(timeoutMs)
			]);
			const [source, served] = [field(identity, 'sourceSha'), field(identity, 'versionId')];
			versionId = typeof served === 'string' ? served : undefined;
			return failures([
				source !== sha && `runs ${String(source)}, expected ${sha}`,
				versionId === undefined && 'serves no version id',
				served !== deployed && `serves ${String(served)}, deployed ${String(deployed)}`
			]);
		},
		'landing page': async (timeoutMs) => {
			const response = await get('/en', timeoutMs);
			const type = response.headers.get('content-type') ?? 'no content type';
			const body = await response.text();
			return response.status === 200 && type.includes('text/html') && /<html[\s>]/i.test(body)
				? undefined
				: `answered ${response.status} with ${type}`;
		},
		'auth health': async (timeoutMs) =>
			field(await json('/api/auth/ok', timeoutMs), 'ok') === true
				? undefined
				: 'answered without ok: true',
		'missing asset': async () => {
			const response = await get(`/_app/immutable/chunks/probe-${crypto.randomUUID()}.js`);
			await response.body?.cancel();
			const cacheControl = response.headers.get('cache-control') ?? 'none';
			const directives = cacheControl
				.toLowerCase()
				.split(',')
				.map((part) => part.trim());
			return response.status === 404 && directives.includes('no-store')
				? undefined
				: `answered ${response.status} with cache-control ${cacheControl}`;
		},
		'binding names': async () => {
			const bindings = field(await workerSettings(), 'bindings');
			if (!Array.isArray(bindings)) return 'Cloudflare listed no bindings';
			const names = new Set(bindings.map((binding) => String(field(binding, 'name'))));
			const expected = new Set([
				...deps.runtimeBindingNames({ build: stage.build, origin: outputs.siteUrl, sha }, {}),
				...PLATFORM_BINDINGS,
				...ALCHEMY_BINDINGS
			]);
			const extra = [...names].filter((bound) => !expected.has(bound));
			toleratedBound = extra.filter((bound) => tolerated.has(bound)).sort();
			const unexpected = extra.filter((bound) => !tolerated.has(bound));
			const missing = [...expected].filter((name) => !names.has(name));
			return failures([
				unexpected.length > 0 && `unexpected ${unexpected.sort().join(', ')}`,
				missing.length > 0 && `missing ${missing.join(', ')}`
			]);
		},
		'compatibility flags': async () => {
			const flags = field(await workerSettings(), 'compatibility_flags');
			const listed = new Set(Array.isArray(flags) ? flags.map(String) : []);
			return failures(
				WEB_COMPATIBILITY.flags.map((flag) => !listed.has(flag) && `missing ${flag}`)
			);
		},
		'graph credentials': async () => {
			const graph = serializedGraph(await deps.readState(`${STACK_NAME}/${name}/Web`, true));
			const probed = PROBED_CREDENTIALS.filter((credential) => deps.env[credential]);
			if (probed.length === 0) return 'the environment holds no credential to look for';
			const leaked = probed.filter((credential) => {
				const value = deps.env[credential] ?? '';
				return graph.includes(value) || graph.includes(JSON.stringify(value).slice(1, -1));
			});
			return leaked.length > 0 ? `holds the value of ${leaked.join(', ')}` : undefined;
		},
		'service image': async () => {
			const { image } = await service();
			const expected = outputs.kind === 'docker' ? outputs.image : '';
			return image === expected || image.startsWith(`${expected}@`)
				? undefined
				: `runs ${image}, expected ${expected}`;
		},
		'task health': async () => {
			const { healthyTasks } = await service();
			return healthyTasks > 0 ? undefined : 'no task is healthy';
		},
		'update status': async () => {
			const { updateState } = await service();
			return updateState === undefined || updateState === 'completed'
				? undefined
				: `the last update is ${updateState}`;
		},
		'environment names': async () => {
			const names = new Set((await service()).environment);
			const expected = new Set([
				...deps.runtimeBindingNames(
					{
						runtime: 'node',
						build: stage.build,
						origin: outputs.siteUrl,
						sha
					},
					webRuntimeEnv(stage)
				),
				...Object.keys(
					productWeb.environment({
						stage: name,
						origin: outputs.siteUrl,
						convex: { url: outputs.convexUrl, siteUrl: outputs.convexSiteUrl }
					})
				),
				'ORIGIN'
			]);
			const unexpected = [...names].filter((bound) => !expected.has(bound)).sort();
			const missing = [...expected].filter((bound) => !names.has(bound)).sort();
			return failures([
				unexpected.length > 0 && `unexpected ${unexpected.join(', ')}`,
				missing.length > 0 && `missing ${missing.join(', ')}`
			]);
		}
	};
	const targetChecks: readonly Check[] =
		outputs.kind === 'cloudflare' ? CLOUDFLARE_CHECKS : DOCKER_CHECKS;
	const routeChecks = ROUTE_CHECKS.filter((check) => targetChecks.includes(check));

	const { deadlineMs, intervalMs, stableMs } = deps.routeWait;
	const deadline = deps.now() + deadlineMs;
	let routeFailures: ReadonlyMap<Check, string | undefined> = new Map([
		[
			outputs.kind === 'cloudflare' ? 'version id' : 'version file',
			`served the deployed version for less than ${stableMs / 1000}s`
		]
	]);
	let stableSince: number | undefined;
	for (;;) {
		const timeoutMs = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - deps.now()));
		const round = new Map(
			await Promise.all(
				routeChecks.map(
					async (check) => [check, await checks[check](timeoutMs).catch(errorMessage)] as const
				)
			)
		);
		const passed = [...round.values()].every((failure) => failure === undefined);
		if (passed) stableSince ??= deps.now();
		else [routeFailures, stableSince] = [round, undefined];
		if (stableSince !== undefined && deps.now() - stableSince >= stableMs) {
			routeFailures = round;
			break;
		}
		if (deadline - deps.now() <= intervalMs) break;
		await deps.sleep(intervalMs);
	}

	const findings: Finding[] = [];
	for (const check of targetChecks) {
		const failure = routeFailures.has(check)
			? routeFailures.get(check)
			: await checks[check](REQUEST_TIMEOUT_MS).catch(errorMessage);
		findings.push({ check, failure });
	}
	return { outputs, versionId, findings, tolerated: toleratedBound };
}

export async function alchemyState(env: NodeJS.ProcessEnv, statePath: string, reveal: boolean) {
	const child = Bun.spawn(
		[...ALCHEMY_CLI, 'state', 'read', statePath, ...(reveal ? ['--reveal'] : [])],
		{
			cwd: INFRA_ROOT,
			env: { ...env, ...ENTRY_ENV, ...STATE_READ_ENV },
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'inherit'
		}
	);
	const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	if (code !== 0) throw new Error(`alchemy state read ${statePath} exited with ${code}.`);
	return stateJson(statePath, text);
}

export const STATE_READ_ENV = {
	ALCHEMY_LOG_FORMAT: 'pretty',
	ALCHEMY_LOG_LEVEL: 'none',
	FORCE_COLOR: '0'
} as const;

export function stateJson(statePath: string, stdout: string): unknown {
	try {
		return JSON.parse(stdout) as unknown;
	} catch {
		throw new Error(`alchemy state read ${statePath} printed no JSON.`);
	}
}

const docker = (endpoint: string, args: readonly string[]) =>
	execFileSync('docker', ['-H', dockerHost(endpoint), ...args], { encoding: 'utf8' });

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

async function dockerService(endpoint: string, name: string): Promise<ServiceState> {
	const inspected: unknown = JSON.parse(docker(endpoint, ['service', 'inspect', name]));
	const service = Array.isArray(inspected) ? inspected[0] : undefined;
	const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);
	const container = field(field(field(service, 'Spec'), 'TaskTemplate'), 'ContainerSpec');
	const environment = field(container, 'Env');
	const healthy = docker(endpoint, [
		'ps',
		'--quiet',
		'--filter',
		`label=com.docker.swarm.service.name=${name}`,
		'--filter',
		'health=healthy'
	]);
	return {
		image: text(field(container, 'Image')) ?? '',
		updateState: text(field(field(service, 'UpdateStatus'), 'State')),
		healthyTasks: healthy.split('\n').filter(Boolean).length,
		environment: Array.isArray(environment)
			? environment.map((entry) => String(entry).split('=')[0] ?? '')
			: []
	};
}

export const processDeps = (env: NodeJS.ProcessEnv): ProbeDeps => ({
	env,
	fetch: (url, init) => fetch(url, init),
	readState: (statePath, reveal) => alchemyState(env, statePath, reveal),
	runtimeBindingNames: (input, env) => {
		const { vars, secrets } = appRuntime(input, env);
		return [...Object.keys(vars), ...Object.keys(secrets)];
	},
	service: dockerService,
	cloudflareApi: CLOUDFLARE_API,
	routeWait: { deadlineMs: 180_000, intervalMs: 3_000, stableMs: 60_000 },
	sleep: (ms) => Bun.sleep(ms),
	now: Date.now
});

if (import.meta.main) {
	try {
		const { outputs, versionId, findings, tolerated } = await probe(
			process.argv.slice(2),
			processDeps(process.env)
		);
		for (const { check, failure } of findings)
			console.log(failure === undefined ? `ok    ${check}` : `FAIL  ${check}: ${failure}`);
		if (tolerated.length > 0) console.log(`note  binding names: tolerated ${tolerated.join(', ')}`);
		if (findings.some((finding) => finding.failure !== undefined)) process.exitCode = 1;
		else if (process.env.GITHUB_OUTPUT)
			appendFileSync(
				process.env.GITHUB_OUTPUT,
				`site-url=${outputs.siteUrl}\nconvex-url=${outputs.convexUrl}\nconvex-site-url=${outputs.convexSiteUrl}\n${versionId ? `version-id=${versionId}\n` : ''}`
			);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
