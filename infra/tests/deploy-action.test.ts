import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '../app.ts';
import { PRODUCT, type Product } from '../product.ts';
import { stageHosting } from '../stage.ts';
import { httpsStandIn, runStep } from './https-stand-in.ts';
import { removeTempDirs } from './temp-dirs.ts';

interface Step {
	readonly name: string;
	readonly if?: string;
	readonly run?: string;
}

const action = Bun.YAML.parse(
	readFileSync(path.join(REPO_ROOT, '.github/actions/deploy-stage/action.yml'), 'utf8')
) as { runs: { steps: Step[] } };

type Value = string | boolean;

function evaluate(expression: string, context: Readonly<Record<string, string>>): boolean {
	const tokens = expression.match(/'[^']*'|==|!=|&&|\|\||[!()]|[\w.-]+/g) ?? [];
	let at = 0;
	const peek = () => tokens[at];
	const take = () => tokens[at++] ?? '';
	const primary = (): Value => {
		const token = take();
		if (token === '!') return !truthy(primary());
		if (token === '(') {
			const value = or();
			take();
			return value;
		}
		if (token.startsWith("'")) return token.slice(1, -1);
		if (token === 'true' || token === 'false') return token === 'true';
		return context[token] ?? '';
	};
	const truthy = (value: Value) => value !== '' && value !== false;
	const comparison = (): Value => {
		const left = primary();
		const operator = peek();
		if (operator !== '==' && operator !== '!=') return left;
		take();
		const right = primary();
		return operator === '==' ? left === right : left !== right;
	};
	const and = (): Value => {
		let value = comparison();
		while (peek() === '&&') {
			take();
			const right = comparison();
			value = truthy(value) && truthy(right);
		}
		return value;
	};
	const or = (): Value => {
		let value = and();
		while (peek() === '||') {
			take();
			const right = and();
			value = truthy(value) || truthy(right);
		}
		return value;
	};
	return truthy(or());
}

function runs(
	stage: string,
	entry: 'deploy' | 'destroy',
	attach = '',
	product: Product = PRODUCT,
	environment = ''
) {
	const { web, backend } = stageHosting(stage, product);
	const context = {
		'inputs.stage': stage,
		'inputs.entry': entry,
		'inputs.attach': attach,
		'inputs.environment': environment,
		'steps.info.outputs.web': web,
		'steps.info.outputs.backend': backend,
		'steps.deploy.outputs.attempted': 'true',
		'steps.probe.outcome': 'success',
		'steps.destroy.outcome': 'success'
	};
	return action.runs.steps
		.filter((step) => step.if === undefined || evaluate(step.if, context))
		.map((step) => step.name.replace(/ \$\{\{ inputs\.stage \}\}$/, ''));
}

describe('deploy-stage action', () => {
	const deploy = [
		'Install app dependencies',
		'Install deploy tool dependencies',
		'Read the stage targets'
	];

	it.each([
		['pr-7', ['Check the zone', 'Check the Convex project', 'Deploy stage', 'Probe stage']],
		[
			'shape',
			[
				'Check the zone',
				'Check the Convex project',
				'Deploy stage',
				'Probe stage',
				'Rehearse a failed web build'
			]
		],
		[
			'prod',
			[
				'Check the zone',
				'Check the Convex project',
				'Deploy stage',
				'Probe stage',
				'Purge the edge cache'
			]
		],
		[
			'selfhost-web',
			[
				'Check the Convex project',
				'Deploy stage',
				'Probe stage',
				'Rehearse the self-hosted release'
			]
		],
		['selfhost', ['Deploy stage', 'Probe stage', 'Rehearse the self-hosted release']],
		['selfhost-suite', ['Deploy stage', 'Probe stage']],
		['preview-10', ['Deploy stage', 'Probe stage']],
		['selfhost-pr-7', ['Deploy stage', 'Probe stage']]
	])('deploys %s with its own steps', (stage, steps) => {
		expect(runs(stage, 'deploy')).toEqual([...deploy, ...steps]);
	});

	const production = (web: Product['hosting']['production']['web']): Product => ({
		...PRODUCT,
		hosting: { ...PRODUCT.hosting, production: { web, backend: 'selfHosted' } }
	});

	it.each([
		['cloudflare', ['Check the zone', 'Deploy stage', 'Probe stage', 'Purge the edge cache']],
		['docker', ['Deploy stage', 'Probe stage']]
	] as const)(
		'deploys prod on %s with a self-hosted backend without a Convex project',
		(web, steps) => {
			expect(runs('prod', 'deploy', '', production(web))).toEqual([...deploy, ...steps]);
		}
	);

	it('refuses staging in the production environment before any other step', () => {
		const first = (stage: string, environment: string) =>
			runs(stage, 'deploy', '', PRODUCT, environment)[0];
		expect(first('staging', 'production')).toBe('Keep staging out of the production environment');
		expect([first('staging', 'preview'), first('prod', 'production')]).toEqual([
			deploy[0],
			deploy[0]
		]);
	});

	it('attaches the external proxy before it probes selfhost-external', () => {
		expect(runs('selfhost-external', 'deploy', 'selfhost-caddy')).toEqual([
			...deploy,
			'Deploy stage',
			'Attach containers to the stage network',
			'Probe stage',
			'Rehearse the self-hosted release'
		]);
	});

	it.each([
		['shape', '', ['Destroy stage']],
		['selfhost-suite', '', ['Destroy stage']],
		['selfhost-web', '', ['Destroy stage', 'Check what the destroy left']],
		[
			'selfhost-external',
			'selfhost-caddy',
			['Detach containers from the stage network', 'Destroy stage', 'Check what the destroy left']
		]
	])('destroys %s', (stage, attach, steps) => {
		expect(runs(stage, 'destroy', attach)).toEqual([
			'Install deploy tool dependencies',
			'Read the stage targets',
			...steps
		]);
	});
});

describe('edge cache purge', () => {
	afterAll(removeTempDirs);

	async function purge(answers: readonly Response[]) {
		const requests: string[] = [];
		await using server = await httpsStandIn(async (request) => {
			requests.push(`${request.method} ${new URL(request.url).pathname} ${await request.text()}`);
			return answers[requests.length - 1] ?? new Response(null, { status: 500 });
		});
		const step = action.runs.steps.find(({ name }) => name === 'Purge the edge cache');
		const { exitCode, stdout } = await runStep(step?.run, {
			PATH: process.env.PATH,
			CURL_HOME: server.home,
			HOME: server.home,
			CF_PURGE_TOKEN: 'token',
			CF_ZONE_ID: 'zone'
		});
		return { exitCode, output: stdout, requests };
	}

	const PURGE = 'POST /client/v4/zones/zone/purge_cache {"purge_everything":true}';
	const failure = () =>
		Response.json({ success: false }, { status: 503, headers: { 'Retry-After': '1' } });

	it('purges after a failed request', async () => {
		const { exitCode, output, requests } = await purge([
			failure(),
			Response.json({ success: true })
		]);
		expect(requests).toEqual([PURGE, PURGE]);
		expect(output).toBe('Cloudflare edge cache purged.\n');
		expect(exitCode).toBe(0);
	}, 20_000);

	it('warns and keeps the deploy green when every request fails', async () => {
		const { exitCode, output, requests } = await purge([
			failure(),
			failure(),
			failure(),
			failure()
		]);
		expect(requests).toEqual([PURGE, PURGE, PURGE, PURGE]);
		expect(output).toStartWith('::warning::Cache purge failed');
		expect(exitCode).toBe(0);
	}, 20_000);
});
