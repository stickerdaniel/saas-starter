import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	type Docker,
	dockerLive,
	Network,
	NetworkProvider,
	toNetworkAttributes,
	type NetworkProps
} from '@alchemy.run/docker';
import { NodeServices } from '@effect/platform-node';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { noopSession } from 'alchemy/Report';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import { afterAll, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const ID = 'c5a4mjf26na3vxly5plhcddnz';
const NAME = 'saas-starter-selfhost';
const LABELS = { 'alchemy::stack': 'net', 'alchemy::stage': 'test', 'alchemy::id': 'Net' };

const inspected = (allocated: boolean): Docker.Network => ({
	Name: NAME,
	Id: ID,
	Created: '2026-12-21T09:41:36.186656003Z',
	Scope: 'swarm',
	Driver: allocated ? 'overlay' : '',
	EnableIPv4: true,
	EnableIPv6: false,
	IPAM: allocated
		? {
				Driver: 'default',
				Options: null,
				Config: [{ Subnet: '10.0.49.0/24', Gateway: '10.0.49.1' }]
			}
		: { Driver: '', Options: null, Config: null },
	Internal: false,
	Attachable: true,
	Options: allocated ? { 'com.docker.network.driver.overlay.vxlanid_list': '4146' } : null,
	Labels: LABELS
});

async function swarmEngine(pendingInspects: number) {
	const dir = await tempDir('docker-swarm-');
	const inspects = path.join(dir, 'inspects');
	const bin = path.join(dir, 'docker');
	await fs.writeFile(
		bin,
		`#!${process.execPath}
const fs = require('fs');
const [object, verb] = process.argv.slice(2);
if (object !== 'network') process.exit(1);
if (verb === 'create') { console.log(${JSON.stringify(ID)}); process.exit(0); }
if (verb === 'inspect') {
	const seen = Number(fs.existsSync(${JSON.stringify(inspects)}) ? fs.readFileSync(${JSON.stringify(inspects)}, 'utf8') : 0);
	fs.writeFileSync(${JSON.stringify(inspects)}, String(seen + 1));
	const allocated = seen >= ${pendingInspects};
	console.log(JSON.stringify([allocated ? ${JSON.stringify(inspected(true))} : ${JSON.stringify(inspected(false))}]));
	process.exit(0);
}
process.exit(1);
`,
		{ mode: 0o755 }
	);
	return { bin, dir };
}

const NET: NetworkProps = { name: NAME, driver: 'overlay', attachable: true };

const planAfter = (
	engine: { readonly bin: string; readonly dir: string },
	recorded?: Network['Attributes']
) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const provider = yield* Network.Provider;
			const output =
				recorded ??
				(yield* provider.reconcile({
					id: 'Net',
					fqn: 'Net',
					instanceId: 'i1',
					news: NET,
					olds: undefined,
					output: undefined,
					session: noopSession,
					bindings: []
				}));
			if (!provider.diff) throw new Error('Docker.Network plans without a diff.');
			const result = yield* provider.diff({
				id: 'Net',
				fqn: 'Net',
				instanceId: 'i1',
				news: NET,
				olds: NET,
				output,
				oldBindings: [],
				newBindings: []
			});
			return { output, action: result?.action ?? 'noop', stables: result?.stables };
		}).pipe(
			Effect.provide(
				NetworkProvider().pipe(
					Layer.provideMerge(
						Layer.mergeAll(
							Layer.succeed(Stack, {
								name: 'net',
								stage: 'test',
								resources: {},
								bindings: {},
								actions: {}
							}),
							Layer.succeed(Stage, 'test'),
							Layer.succeed(AlchemyContext, { dotAlchemy: engine.dir, dev: false, adopt: false })
						).pipe(
							Layer.provideMerge(dockerLive({ bin: engine.bin })),
							Layer.provideMerge(NodeServices.layer)
						)
					)
				)
			)
		)
	);

afterAll(removeTempDirs);

describe('Docker overlay network', () => {
	it('records the network Swarm allocated, so the next deploy keeps it', async () => {
		const engine = await swarmEngine(2);
		const { output, action } = await planAfter(engine);
		expect(output.driver).toBe('overlay');
		expect(output.ipam.config).toEqual([
			{ subnet: '10.0.49.0/24', gateway: '10.0.49.1', ipRange: undefined, auxAddresses: {} }
		]);
		expect(action).toBe('noop');
	});

	it('updates a network recorded before allocation in place under the same name', async () => {
		const engine = await swarmEngine(0);
		const { action, stables } = await planAfter(engine, toNetworkAttributes(inspected(false)));
		expect(action).toBe('update');
		expect(stables).toEqual(['name']);
	});
});
