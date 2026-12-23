import { describe, expect, it } from 'bun:test';
import { cleanup, recordedPullRequests, type CleanupDeps } from './cleanup.ts';
import type { HostObject } from './preview-host.ts';
import { PRODUCT } from './product.ts';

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
		engineTime: hostCall,
		pruneEngine: hostCall,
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
		expect(logs.at(-1)).toContain(`${PRODUCT.name}-pr-12 answers 404`);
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
	{ kind: 'service', name: `${PRODUCT.name}-${stage}-web`, changedAt: '2026-12-22T08:18:20.398Z' },
	{ kind: 'container', name: `${PRODUCT.name}-${stage}-web.1.x0b604azd1x6zn1t5e4as06qr` }
];
const backendObjects = (stage: string): HostObject[] => [
	{ kind: 'container', name: `${PRODUCT.name}-${stage}-backend` },
	{ kind: 'volume', name: `${PRODUCT.name}-${stage}-backend-data` }
];
const image = (stage: string, tag: string): HostObject => ({
	kind: 'image',
	name: `${PRODUCT.name}-${stage}-web:${tag}`
});
const wholeStage = (stage: string) => [
	...webService(stage),
	...backendObjects(stage),
	image(stage, 'preview-32d1705c5ed1')
];
const PROXY: HostObject = { kind: 'container', name: `${PRODUCT.name}-previews-proxy` };

interface Host {
	objects: HostObject[];
	recorded: string[];
	open: number[];
	destroyLeaves: (object: HostObject) => boolean;
	destroyExit: number;
	stuck: string[];
	now: string;
	pruneExit: number;
}

function previewHost(overrides: Partial<Host> = {}) {
	const host: Host = {
		objects: [PROXY],
		recorded: [],
		open: [],
		destroyLeaves: () => false,
		destroyExit: 0,
		stuck: [],
		now: '2026-12-22T09:00:00Z',
		pruneExit: 0,
		...overrides
	};
	const contexts: string[] = [];
	const destroyed: string[] = [];
	const logs: string[] = [];
	const prunes: string[][] = [];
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
			if (contexts.includes(`${PRODUCT.name}-${stage}`))
				host.objects = host.objects.filter(
					(object) =>
						!object.name.startsWith(`${PRODUCT.name}-${stage}-`) || host.destroyLeaves(object)
				);
			return 0;
		},
		engineObjects: () => host.objects,
		engineTime: () => Date.parse(host.now),
		pruneEngine: () => {
			prunes.push(names());
			return host.pruneExit;
		},
		removeObject: (_endpoint, { name }) => {
			if (!host.stuck.includes(name))
				host.objects = host.objects.filter((object) => object.name !== name);
		},
		sleep: async () => undefined,
		output: () => undefined,
		log: (line) => logs.push(line)
	};
	const names = () => host.objects.map(({ name }) => name);
	return { deps, host, destroyed, logs, names, prunes };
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
		expect(logs.at(-1)).toContain(`left volume ${PRODUCT.name}-selfhost-pr-1-backend-data`);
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
		const name = `${PRODUCT.name}-selfhost-pr-1-backend-data`;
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

describe('preview host expiry and prune', () => {
	const NOW = '2031-03-20T04:41:00.000Z';
	const daysAgo = (days: number) =>
		new Date(Date.parse(NOW) - days * 24 * 60 * 60 * 1000).toISOString();
	const backendAged = (stage: string, container: number, volume: number): HostObject[] => [
		{
			kind: 'container',
			name: `${PRODUCT.name}-${stage}-backend`,
			changedAt: daysAgo(container)
		},
		{ kind: 'volume', name: `${PRODUCT.name}-${stage}-backend-data`, changedAt: daysAgo(volume) }
	];
	const stageAged = (stage: string, updated: number, created: number): HostObject[] => [
		{ kind: 'service', name: `${PRODUCT.name}-${stage}-web`, changedAt: daysAgo(updated) },
		...backendAged(stage, created, created),
		image(stage, 'preview-32d1705c5ed1')
	];
	const openHost = (objects: HostObject[], overrides: Partial<Host> = {}) =>
		previewHost({ objects: [PROXY, ...objects], open: [1, 2, 3], now: NOW, ...overrides });
	const PROXY_ONLY = [PROXY.name];

	it('destroys the stage of an open pull request that last changed 9 days ago', async () => {
		const { deps, destroyed, names } = openHost(stageAged('selfhost-pr-1', 9, 9), {
			recorded: ['selfhost-pr-1']
		});
		expect(await cleanup(['host'], deps)).toBe(0);
		expect(destroyed).toEqual(['selfhost-pr-1']);
		expect(names()).toEqual(PROXY_ONLY);
	});

	it('keeps a stage created 9 days ago and updated yesterday', async () => {
		const stage = stageAged('selfhost-pr-1', 1, 9);
		const { deps, names } = openHost(stage, { recorded: ['selfhost-pr-1'] });
		expect(await cleanup(['host'], deps)).toBe(0);
		expect(names()).toHaveLength(1 + stage.length);
	});

	it('ages a stage without a web service from its container', async () => {
		const young = backendAged('selfhost-pr-2', 1, 9);
		const { deps, names } = openHost([...backendAged('selfhost-pr-1', 8, 9), ...young]);
		expect(await cleanup(['host'], deps)).toBe(0);
		expect(names()).toEqual([PROXY.name, ...young.map(({ name }) => name)]);
	});

	it('expires no stage of another family', async () => {
		const objects = [...stageAged('pr-5', 90, 90), ...stageAged('preview-1', 90, 90)];
		const { deps, destroyed, names } = openHost(objects, { recorded: ['pr-5', 'preview-1'] });
		expect(await cleanup(['host', '--expire-after-days', '0'], deps)).toBe(0);
		expect(destroyed).toEqual([]);
		expect(names()).toHaveLength(1 + objects.length);
	});

	it('leaves the age out of the cleanup of a single stage', async () => {
		const stage = stageAged('selfhost-pr-1', 9, 9);
		const { deps, names, prunes } = openHost(stage);
		expect(await clean('selfhost-pr-1', deps)).toBe(0);
		expect(names()).toHaveLength(1 + stage.length);
		expect(prunes).toEqual([]);
	});

	it.each([
		['0', 1, 0],
		['30', 9, 4]
	])('takes a limit of %s days over the product value', async (days, age, left) => {
		const { deps, names } = openHost(stageAged('selfhost-pr-1', age, age));
		expect(await cleanup(['host', '--expire-after-days', days], deps)).toBe(0);
		expect(names()).toHaveLength(1 + left);
	});

	it.each(['', ' ', '-1', '1.5', '7d', '1e1', 'null'])(
		'refuses a limit of %p days before it destroys anything',
		async (days) => {
			const { deps, destroyed, names, prunes } = openHost(stageAged('selfhost-pr-9', 9, 9), {
				recorded: ['selfhost-pr-9']
			});
			await expect(cleanup(['host', `--expire-after-days=${days}`], deps)).rejects.toThrow(
				'--expire-after-days must be a whole number of days'
			);
			expect(destroyed).toEqual([]);
			expect(names()).toHaveLength(5);
			expect(prunes).toEqual([]);
		}
	);

	it('refuses a limit for a single stage', async () => {
		const { deps, names } = openHost(stageAged('selfhost-pr-9', 9, 9));
		await expect(
			cleanup(['host', '--stage', 'selfhost-pr-9', '--expire-after-days', '1'], deps)
		).rejects.toThrow('without --stage');
		expect(names()).toHaveLength(5);
	});

	it('expires and prunes after the failure of another stage, and exits non-zero', async () => {
		const stuck = backendAged('selfhost-pr-1', 9, 9);
		const { deps, names, prunes } = openHost(
			[...stuck, ...stageAged('selfhost-pr-2', 9, 9), ...stageAged('selfhost-pr-4', 1, 1)],
			{ stuck: stuck.map(({ name }) => name) }
		);
		const left = [PROXY.name, ...stuck.map(({ name }) => name)];
		expect(await cleanup(['host'], deps)).toBe(1);
		expect(names()).toEqual(left);
		expect(prunes).toEqual([left]);
	});

	it('prunes an engine that lists no stage', async () => {
		const { deps, prunes } = openHost([]);
		expect(await cleanup(['host'], deps)).toBe(0);
		expect(prunes).toEqual([PROXY_ONLY]);
	});

	it('exits non-zero when the prune fails', async () => {
		const { deps } = openHost([], { pruneExit: 1 });
		expect(await cleanup(['host'], deps)).toBe(1);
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
