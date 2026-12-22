import { describe, expect, it } from 'bun:test';
import { cleanup, recordedPullRequests, type CleanupDeps } from './cleanup.ts';
import type { HostObject } from './preview-host.ts';

const ZONE_ENV = { WORKERS_SUBDOMAIN: 'zone', CONVEX_PROJECT_ID: '7' };

interface World {
	open: boolean | Error;
	recorded: string[];
	workerAfter: number;
	deploymentsAfter: unknown[];
	destroyExit: number;
}

function harness(overrides: Partial<World> = {}) {
	const world: World = {
		open: false,
		recorded: ['SaasStarter/pr-12/', 'SaasStarter/prod/'],
		workerAfter: 404,
		deploymentsAfter: [{ name: 'other-deployment-1', reference: 'pr-3' }],
		destroyExit: 0,
		...overrides
	};
	const destroyed: string[] = [];
	const outputs: string[] = [];
	const logs: string[] = [];
	const hostCall = () => {
		throw new Error('A pr-<number> stage made an engine call.');
	};
	const deps: CleanupDeps = {
		env: ZONE_ENV,
		connectEngine: hostCall,
		engineObjects: hostCall,
		removeObject: hostCall,
		sleep: async () => undefined,
		pullRequestOpen: async () => {
			if (world.open instanceof Error) throw world.open;
			return world.open;
		},
		stateList: async (path) => (path === '' ? ['SaasStarter/'] : world.recorded),
		readState: async () => ({ attr: { deploymentName: 'preview-deployment-12' } }),
		destroy: async (stage) => {
			destroyed.push(stage);
			if (world.destroyExit === 0)
				world.recorded = world.recorded.filter((entry) => !entry.includes(`/${stage}/`));
			return world.destroyExit;
		},
		workerStatus: async () => (destroyed.length > 0 ? world.workerAfter : 200),
		convexDeployments: async () =>
			destroyed.length > 0
				? world.deploymentsAfter
				: [...world.deploymentsAfter, { name: 'preview-deployment-12', reference: 'pr-12' }],
		output: (line) => outputs.push(line),
		log: (line) => logs.push(line)
	};
	return { deps, destroyed, outputs, logs };
}

describe('preview cleanup', () => {
	it('destroys the stage of a closed pull request and confirms each resource is gone', async () => {
		const { deps, destroyed, logs } = harness();
		expect(await cleanup(['destroy', '--pull-request', '12'], deps)).toBe(0);
		expect(destroyed).toEqual(['pr-12']);
		expect(logs.at(-1)).toContain('saas-starter-pr-12 answers 404');
	});

	it('keeps the stage of an open pull request', async () => {
		const { deps, destroyed } = harness({ open: true });
		expect(await cleanup(['destroy', '--pull-request', '12'], deps)).toBe(0);
		expect(destroyed).toEqual([]);
	});

	it('retires the stage of an open pull request on request', async () => {
		const { deps, destroyed } = harness({ open: true });
		expect(await cleanup(['destroy', '--pull-request', '12', '--retire'], deps)).toBe(0);
		expect(destroyed).toEqual(['pr-12']);
	});

	it('deletes nothing when GitHub does not answer', async () => {
		const { deps, destroyed } = harness({ open: new Error('GitHub answered 502.') });
		await expect(cleanup(['destroy', '--pull-request', '12'], deps)).rejects.toThrow('502');
		expect(destroyed).toEqual([]);
	});

	it('runs no destroy for a stage without recorded state', async () => {
		const { deps, destroyed } = harness({ recorded: ['SaasStarter/prod/'] });
		expect(await cleanup(['destroy', '--pull-request', '12'], deps)).toBe(0);
		expect(destroyed).toEqual([]);
	});

	it.each([
		['the Worker still answers', { workerAfter: 200 }],
		[
			'Convex still lists the deployment',
			{ deploymentsAfter: [{ name: 'preview-deployment-12', reference: 'pr-12' }] }
		]
	])('fails when %s after the destroy', async (_case, world) => {
		const { deps } = harness(world);
		expect(await cleanup(['destroy', '--pull-request', '12'], deps)).toBe(1);
	});

	it('returns the exit code of a failed destroy', async () => {
		const { deps } = harness({ destroyExit: 3 });
		expect(await cleanup(['destroy', '--pull-request', '12'], deps)).toBe(3);
	});

	it.each(['0', '-1', '12a', '1e3', ''])('refuses the pull request number %p', async (value) => {
		const { deps, destroyed } = harness();
		await expect(cleanup(['destroy', '--pull-request', value], deps)).rejects.toThrow(
			'--pull-request'
		);
		expect(destroyed).toEqual([]);
	});

	it('lists the recorded pull request stages for the sweep', async () => {
		const { deps, outputs } = harness({
			recorded: [
				'SaasStarter/pr-40/',
				'SaasStarter/prod/',
				'SaasStarter/pr-7/',
				'SaasStarter/shape/'
			]
		});
		expect(await cleanup(['stages'], deps)).toBe(0);
		expect(outputs).toEqual(['numbers=[7,40]']);
	});
});

const HOST_ENV = {
	DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@previews.example.test',
	DEPLOY_PREVIEW_ORIGIN: 'https://example-previews.dev',
	CONVEX_INSTANCE_SECRET: 'd'.repeat(64)
};

const webService = (stage: string): HostObject[] => [
	{ kind: 'service', name: `saas-starter-${stage}-web`, changedAt: '2026-12-22T08:18:20.398Z' },
	{ kind: 'container', name: `saas-starter-${stage}-web.1.x0b604azd1x6zn1t5e4as06qr` }
];
const backendObjects = (stage: string): HostObject[] => [
	{ kind: 'container', name: `saas-starter-${stage}-backend` },
	{ kind: 'volume', name: `saas-starter-${stage}-backend-data` }
];
const image = (stage: string, tag: string): HostObject => ({
	kind: 'image',
	name: `saas-starter-${stage}-web:${tag}`
});
const wholeStage = (stage: string) => [
	...webService(stage),
	...backendObjects(stage),
	image(stage, 'preview-32d1705c5ed1')
];
const PROXY: HostObject = { kind: 'container', name: 'saas-starter-previews-proxy' };

interface Host {
	objects: HostObject[];
	recorded: string[];
	open: number[];
	destroyLeaves: (object: HostObject) => boolean;
	destroyExit: number;
	stuck: string[];
}

function previewHost(overrides: Partial<Host> = {}) {
	const host: Host = {
		objects: [PROXY],
		recorded: [],
		open: [],
		destroyLeaves: () => false,
		destroyExit: 0,
		stuck: [],
		...overrides
	};
	const contexts: string[] = [];
	const destroyed: string[] = [];
	const logs: string[] = [];
	const cloudCall = async () => {
		throw new Error('A preview host stage made a Worker or a Convex request.');
	};
	const deps: CleanupDeps = {
		env: HOST_ENV,
		pullRequestOpen: async (number) => host.open.includes(number),
		stateList: async (path) =>
			path === '' ? ['SaasStarter/'] : host.recorded.map((stage) => `SaasStarter/${stage}/`),
		readState: cloudCall,
		workerStatus: cloudCall,
		convexDeployments: cloudCall,
		connectEngine: (name) => contexts.push(name),
		destroy: async (stage) => {
			destroyed.push(stage);
			if (host.destroyExit !== 0) return host.destroyExit;
			host.recorded = host.recorded.filter((name) => name !== stage);
			if (contexts.includes(`saas-starter-${stage}`))
				host.objects = host.objects.filter(
					(object) =>
						!object.name.startsWith(`saas-starter-${stage}-`) || host.destroyLeaves(object)
				);
			return 0;
		},
		engineObjects: () => host.objects,
		removeObject: (_endpoint, { name }) => {
			if (!host.stuck.includes(name))
				host.objects = host.objects.filter((object) => object.name !== name);
		},
		sleep: async () => undefined,
		output: () => undefined,
		log: (line) => logs.push(line)
	};
	const names = () => host.objects.map(({ name }) => name);
	return { deps, host, destroyed, logs, names };
}

const clean = (stage: string, deps: CleanupDeps) => cleanup(['host', '--stage', stage], deps);

describe('preview host cleanup', () => {
	it('destroys a recorded stage from a runner without its context', async () => {
		const { deps, destroyed, names } = previewHost({
			objects: [PROXY, ...wholeStage('selfhost-pr-1')],
			recorded: ['selfhost-pr-1']
		});
		expect(await clean('selfhost-pr-1', deps)).toBe(0);
		expect(destroyed).toEqual(['selfhost-pr-1']);
		expect(names()).toEqual([PROXY.name]);
	});

	it('removes the image tags of earlier commits', async () => {
		const { deps, names } = previewHost({
			objects: [
				...wholeStage('selfhost-pr-1'),
				image('selfhost-pr-1', 'preview-30efd55328ce'),
				image('selfhost-pr-1', 'preview-9b1c02d4e5f6')
			],
			recorded: ['selfhost-pr-1'],
			destroyLeaves: ({ name }) => /:preview-(30|9b)/.test(name)
		});
		expect(await clean('selfhost-pr-1', deps)).toBe(0);
		expect(names()).toEqual([]);
	});

	it('removes a volume that a successful destroy left, and reports it as a failure', async () => {
		const { deps, logs, names } = previewHost({
			objects: wholeStage('selfhost-pr-1'),
			recorded: ['selfhost-pr-1'],
			destroyLeaves: ({ kind }) => kind === 'volume'
		});
		expect(await clean('selfhost-pr-1', deps)).toBe(1);
		expect(names()).toEqual([]);
		expect(logs.at(-1)).toContain('left volume saas-starter-selfhost-pr-1-backend-data');
	});

	it('cleans a partial stage that has no recorded state', async () => {
		const { deps, destroyed, names } = previewHost({ objects: backendObjects('selfhost-pr-1') });
		expect(await clean('selfhost-pr-1', deps)).toBe(0);
		expect(destroyed).toEqual([]);
		expect(names()).toEqual([]);
	});

	it('leaves a stage whose number starts with the same digits alone', async () => {
		const neighbour = wholeStage('selfhost-pr-10');
		const { deps, names } = previewHost({
			objects: [...wholeStage('selfhost-pr-1'), ...neighbour]
		});
		expect(await clean('selfhost-pr-1', deps)).toBe(0);
		expect(names()).toEqual(neighbour.map(({ name }) => name));
	});

	it('fails when an object survives its removal', async () => {
		const name = 'saas-starter-selfhost-pr-1-backend-data';
		const { deps, logs } = previewHost({ objects: backendObjects('selfhost-pr-1'), stuck: [name] });
		expect(await clean('selfhost-pr-1', deps)).toBe(1);
		expect(logs.at(-1)).toContain(`the engine still lists volume ${name}`);
	});

	it('keeps the objects of a stage whose destroy failed, so the next run can retry it', async () => {
		const { deps, names } = previewHost({
			objects: backendObjects('selfhost-pr-1'),
			recorded: ['selfhost-pr-1'],
			destroyExit: 3
		});
		expect(await clean('selfhost-pr-1', deps)).toBe(3);
		expect(names()).toHaveLength(2);
	});

	it('keeps the stage of an open pull request until it is retired', async () => {
		const { deps, names } = previewHost({
			objects: wholeStage('selfhost-pr-1'),
			recorded: ['selfhost-pr-1'],
			open: [1]
		});
		expect(await clean('selfhost-pr-1', deps)).toBe(0);
		expect(names()).toHaveLength(5);
		expect(await cleanup(['host', '--stage', 'selfhost-pr-1', '--retire'], deps)).toBe(0);
		expect(names()).toEqual([]);
	});

	it.each(['pr-1', 'prod', 'selfhost'])('refuses stage %s', async (stage) => {
		const { deps, destroyed } = previewHost({ recorded: [stage] });
		await expect(cleanup(['host', '--stage', stage, '--retire'], deps)).rejects.toThrow();
		expect(destroyed).toEqual([]);
	});

	it('sweeps every closed pull request that the engine or the state store knows', async () => {
		const { deps, destroyed, names } = previewHost({
			objects: [
				PROXY,
				...backendObjects('selfhost-pr-4'),
				...wholeStage('selfhost-pr-3'),
				...wholeStage('preview-1')
			],
			recorded: ['selfhost-pr-3', 'selfhost-pr-12', 'pr-5', 'preview-1'],
			open: [3]
		});
		expect(await cleanup(['host'], deps)).toBe(0);
		expect(destroyed).toEqual(['selfhost-pr-12']);
		expect(names()).toEqual(
			[PROXY, ...wholeStage('selfhost-pr-3'), ...wholeStage('preview-1')].map(({ name }) => name)
		);
	});

	it('cleans the other stages of a sweep when one fails, and exits non-zero', async () => {
		const { deps, names } = previewHost({
			objects: [...backendObjects('selfhost-pr-1'), ...backendObjects('selfhost-pr-2')]
		});
		const unanswered: CleanupDeps = {
			...deps,
			pullRequestOpen: async (number) => {
				if (number === 1) throw new Error('GitHub answered 502.');
				return false;
			}
		};
		expect(await cleanup(['host'], unanswered)).toBe(1);
		expect(names()).toEqual(backendObjects('selfhost-pr-1').map(({ name }) => name));
	});
});

describe('recorded stages', () => {
	it('reads only pr-<number> stages of the stack', () => {
		expect(
			recordedPullRequests([
				'SaasStarter/pr-3/',
				'SaasStarter/pr-03/',
				'SaasStarter/pr-x/',
				'Other/pr-5/',
				'  SaasStarter/pr-9  '
			])
		).toEqual([3, 9]);
	});
});
