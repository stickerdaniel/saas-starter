import { DeploymentError, requireCommand, type DeploymentExecution } from '../release/execution';

const DEPLOY_TAG = 'deploy';

const WORKER_UPLOAD_ENV = { _VARLOCK_FILTER: `!#${DEPLOY_TAG}` } as const;

function parseJson(text: string, source: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		throw new DeploymentError('command_failed', `${source} printed no JSON.`);
	}
}

async function itemNames(
	execution: DeploymentExecution,
	args: readonly string[],
	env?: Readonly<Record<string, string>>
): Promise<Set<string>> {
	const result = await execution.run({
		command: 'bunx',
		args: ['varlock', 'load', ...args, '--format', 'json-full', '--compact'],
		env
	});
	requireCommand(result, 'Reading the env schema failed.');
	const blob = parseJson(result.stdout, 'varlock load');
	if (
		typeof blob !== 'object' ||
		blob === null ||
		!('config' in blob) ||
		typeof blob.config !== 'object' ||
		blob.config === null
	) {
		throw new DeploymentError('command_failed', 'varlock load printed no config.');
	}
	return new Set(Object.keys(blob.config));
}

async function deployItemNames(execution: DeploymentExecution): Promise<Set<string>> {
	const names = await itemNames(execution, ['--filter', `#${DEPLOY_TAG}`]);
	if (names.size === 0) {
		throw new DeploymentError('configuration', `The env schema has no #${DEPLOY_TAG} items.`);
	}
	return names;
}

export async function uploadWorker(
	execution: DeploymentExecution,
	args: readonly string[],
	failure: string
): Promise<void> {
	const tagged = await deployItemNames(execution);
	const uploaded = await itemNames(execution, [], WORKER_UPLOAD_ENV);
	const leaked = [...uploaded].filter((name) => tagged.has(name));
	if (leaked.length > 0) {
		throw new DeploymentError(
			'configuration',
			`varlock ignored _VARLOCK_FILTER and would upload ${leaked.join(', ')}.`
		);
	}
	requireCommand(
		await execution.run({ command: 'bunx', args, output: 'inherit', env: WORKER_UPLOAD_ENV }),
		failure
	);
}

async function workerSecretNames(
	execution: DeploymentExecution,
	worker: readonly string[]
): Promise<string[]> {
	const result = await execution.run({
		command: 'bunx',
		args: ['wrangler', 'secret', 'list', '--format', 'json', ...worker]
	});
	requireCommand(result, 'Listing the Worker secrets failed.', { showOutput: true });
	const secrets = parseJson(result.stdout, 'wrangler secret list');
	if (!Array.isArray(secrets)) {
		throw new DeploymentError('command_failed', 'wrangler secret list printed no array.');
	}
	return secrets.flatMap((secret: unknown) =>
		typeof secret === 'object' &&
		secret !== null &&
		'name' in secret &&
		typeof secret.name === 'string'
			? [secret.name]
			: []
	);
}

export async function pruneDeploySecrets(execution: DeploymentExecution): Promise<void> {
	const tagged = await deployItemNames(execution);
	const override = execution.env.WRANGLER_CI_OVERRIDE_NAME;
	const worker = override ? ['--name', override] : [];
	const stale = (await workerSecretNames(execution, worker)).filter((name) => tagged.has(name));
	for (const name of stale) {
		console.log(`Deleting the #${DEPLOY_TAG} secret ${name} from the Worker.`);
		requireCommand(
			await execution.run({
				command: 'bunx',
				args: ['wrangler', 'secret', 'delete', name, ...worker]
			}),
			`Deleting the Worker secret ${name} failed.`,
			{ showOutput: true }
		);
	}
}
