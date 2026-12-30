import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { ALCHEMY_CLI, ENTRY_ENV } from '../alchemy-cli.ts';
import { type FakeConvex, fakeConvex } from './fake-convex.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

setDefaultTimeout(180_000);

const STACK = fileURLToPath(import.meta.resolve('./convex-cloud-stack.ts'));
const TEAM = 42;
const OTHER_TEAM = 77;

interface StandInDeployment {
	readonly name: string;
	readonly teamId: number;
	readonly type: 'prod' | 'preview';
	readonly reference: string;
	projectId: number;
	keys: Array<{ readonly name: string; readonly allowedActions: readonly string[] }>;
}

const urlOf = (deployment: StandInDeployment) => `https://${deployment.name}.convex.cloud`;

const ok = (body: unknown) => ({ status: 200, body });

const convexCloud = () => {
	const deployments: StandInDeployment[] = [];
	let created = 0;
	let tokenTeam = TEAM;
	const add = (
		projectId: number,
		type: StandInDeployment['type'] = 'prod',
		reference = 'production',
		teamId = tokenTeam
	) => {
		created += 1;
		const deployment = {
			name: `stand-in-${created}`,
			teamId,
			type,
			reference,
			projectId,
			keys: []
		} satisfies StandInDeployment;
		deployments.push(deployment);
		return deployment;
	};
	const described = (deployment: StandInDeployment) => ({
		id: Number(deployment.name.split('-').at(-1)),
		name: deployment.name,
		createTime: 1,
		deploymentType: deployment.type,
		projectId: deployment.projectId,
		region: 'us-east-1',
		isDefault: deployment.type === 'prod',
		reference: deployment.reference,
		deploymentUrl: urlOf(deployment),
		kind: 'cloud',
		class: 's16'
	});
	const api = fakeConvex((route, body) => {
		const [collection, id, action] = route.split('/').slice(1);
		if (collection === 'token_details')
			return ok({ type: 'teamToken', id: 1, teamId: tokenTeam, name: 'stand-in', createTime: 1 });
		if (collection === 'projects' && action === 'create_deployment') {
			const { type, reference } = body as {
				type: StandInDeployment['type'];
				reference?: string;
			};
			return ok(
				described(add(Number(id), type, type === 'preview' ? `preview/${reference}` : 'production'))
			);
		}
		const deployment = deployments.find(
			(candidate) =>
				candidate.teamId === tokenTeam &&
				(collection === 'projects' ? candidate.projectId === Number(id) : candidate.name === id)
		);
		if (deployment === undefined)
			return { status: 404, body: { code: 'DeploymentNotFound', message: 'absent' } };
		switch (action) {
			case 'transfer':
				deployment.projectId = (body as { destinationProjectId: number }).destinationProjectId;
				return ok({});
			case 'list_deploy_keys':
				return ok(deployment.keys.map((key, index) => ({ ...key, id: index, creationTime: 1 })));
			case 'create_deploy_key':
				deployment.keys.push(body as StandInDeployment['keys'][number]);
				return ok({ deployKey: 'stand-in-deploy-key' });
			case 'delete_deploy_key':
				deployment.keys = deployment.keys.filter((key) => key.name !== (body as { id: string }).id);
				return ok({});
			default:
				return ok(described(deployment));
		}
	});
	return {
		api,
		add,
		remove: (name: string) => {
			deployments.splice(
				deployments.findIndex((deployment) => deployment.name === name),
				1
			);
		},
		useTokenOf: (teamId: number) => {
			tokenTeam = teamId;
		}
	};
};

let cloud: ReturnType<typeof convexCloud>;
let cwd: string;
let runs: number;

beforeEach(async () => {
	cloud = convexCloud();
	cwd = await tempDir('convex-cloud-');
	runs = 0;
});
afterEach(() => cloud.api.stop());
afterAll(removeTempDirs);

const deploy = async (stage: 'prod' | 'pr-4', projectId: number) => {
	runs += 1;
	const before = cloud.api.requests.length;
	const child = Bun.spawn([...ALCHEMY_CLI, 'deploy', STACK, '--stage', stage, '--yes'], {
		cwd,
		env: {
			...ENTRY_ENV,
			PATH: process.env.PATH,
			HOME: cwd,
			TMPDIR: cwd,
			ALCHEMY_STATE_PASSPHRASE: 'stand-in',
			CONVEX_ACCESS_TOKEN: 'stand-in',
			CONVEX_API_BASE_URL: cloud.api.url,
			CONVEX_PROJECT_ID: String(projectId),
			WORKERS_SUBDOMAIN: 'zone',
			STAND_IN_RUN_KEY: `release-${runs}`
		},
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited
	]);
	return {
		exitCode,
		output: stdout + stderr,
		url: /url: '([^']+)'/.exec(stdout)?.[1],
		requests: cloud.api.requests.slice(before)
	};
};

const deployed = async (stage: 'prod' | 'pr-4', projectId: number, name: string) => {
	const run = await deploy(stage, projectId);
	expect(run).toMatchObject({ exitCode: 0, url: `https://${name}.convex.cloud` });
	return run;
};

const to = (requests: FakeConvex['requests'], pattern: RegExp) =>
	requests.map((request) => request.path).filter((route) => pattern.test(route));

describe('Convex Cloud deployment of a stage', () => {
	it('moves to another project and keeps its URL', async () => {
		await deployed('prod', 1, 'stand-in-1');
		const { requests } = await deployed('prod', 2, 'stand-in-1');
		expect(requests).toContainEqual({
			path: '/deployments/stand-in-1/transfer',
			body: { destinationProjectId: 2 }
		});
	});

	it.each([
		{ token: 'the same team', teamId: TEAM, error: 'DeploymentVanished' },
		{ token: 'another team', teamId: OTHER_TEAM, error: 'WrongTeam' }
	])(
		'is not replaced by the default of another project with a token of $token',
		async ({ teamId, error }) => {
			await deployed('prod', 1, 'stand-in-1');
			cloud.add(2, 'prod', 'production', teamId);
			if (teamId === TEAM) cloud.remove('stand-in-1');
			cloud.useTokenOf(teamId);
			const { exitCode, output, url, requests } = await deploy('prod', 2);
			expect({
				exitCode,
				url,
				otherProject: to(requests, /^\/projects\/2\//),
				createdKeys: to(requests, /\/create_deploy_key$/)
			}).toEqual({ exitCode: 1, url: undefined, otherProject: [], createdKeys: [] });
			expect(output).toContain(error);
		}
	);

	it('is not taken over without a state', async () => {
		cloud.add(1);
		const { exitCode, output, requests } = await deploy('prod', 1);
		expect(exitCode).toBe(1);
		expect(output).toContain('OwnedBySomeoneElse');
		expect(to(requests, /\/create_/)).toEqual([]);
	});

	it('is created in a project without a production deployment', async () => {
		const { requests } = await deployed('prod', 1, 'stand-in-1');
		expect(requests).toContainEqual({
			path: '/projects/1/create_deployment',
			body: { type: 'prod' }
		});
	});

	it('is found again in its own project after a refused move', async () => {
		await deployed('prod', 1, 'stand-in-1');
		cloud.remove('stand-in-1');
		expect((await deploy('prod', 2)).output).toContain('DeploymentVanished');
		cloud.add(1);
		await deployed('prod', 1, 'stand-in-2');
	});

	it('is the existing preview of the new project when a preview expired', async () => {
		await deployed('pr-4', 1, 'stand-in-1');
		cloud.remove('stand-in-1');
		cloud.add(2, 'preview', 'preview/pr-4');
		await deployed('pr-4', 2, 'stand-in-2');
	});

	it('is created again when a preview expired', async () => {
		await deployed('pr-4', 1, 'stand-in-1');
		cloud.remove('stand-in-1');
		const { requests } = await deployed('pr-4', 1, 'stand-in-2');
		expect(requests).toContainEqual({
			path: '/projects/1/create_deployment',
			body: { type: 'preview', reference: 'pr-4' }
		});
	});
});
