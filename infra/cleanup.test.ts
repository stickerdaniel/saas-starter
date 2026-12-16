import { describe, expect, it } from 'bun:test';
import { cleanup, recordedPullRequests, type CleanupDeps } from './cleanup.ts';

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
	const deps: CleanupDeps = {
		env: ZONE_ENV,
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
