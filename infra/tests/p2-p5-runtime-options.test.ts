import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	Container,
	ContainerProvider,
	dockerLive,
	Service,
	ServiceProvider,
	type ContainerProps,
	type ServiceProps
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

const SWAP_ANNOTATION = 'org.systemd.property.MemorySwapMax=uint64 0';

async function fakeEngine() {
	const dir = await tempDir('docker-engine-');
	const calls = path.join(dir, 'calls.jsonl');
	const created = path.join(dir, 'created');
	const init = path.join(dir, 'init');
	const bin = path.join(dir, 'docker');
	await fs.writeFile(
		bin,
		`#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
const [object, verb] = args;
const setInit = () => {
	if (args.includes('--init')) fs.writeFileSync(${JSON.stringify(init)}, 'true');
	if (args.includes('--init=false')) fs.writeFileSync(${JSON.stringify(init)}, 'false');
};
if (verb === 'create') { fs.writeFileSync(${JSON.stringify(created)}, 'web'); setInit(); console.log('id1'); process.exit(0); }
if (verb === 'update') { setInit(); process.exit(0); }
if (verb === 'inspect') {
	if (!fs.existsSync(${JSON.stringify(created)})) { console.error('Error: no such ' + object); process.exit(1); }
	const name = fs.readFileSync(${JSON.stringify(created)}, 'utf8');
	const Init = fs.existsSync(${JSON.stringify(init)}) && fs.readFileSync(${JSON.stringify(init)}, 'utf8') === 'true';
	console.log(JSON.stringify([object === 'service'
		? { ID: 'id1', Spec: { Name: name, Mode: { Replicated: { Replicas: 1 } }, TaskTemplate: { ContainerSpec: { Image: 'example:1', Init } } } }
		: { Id: 'id1', Name: '/' + name, State: { Running: false }, Config: { Labels: {} }, HostConfig: {}, NetworkSettings: { Networks: {} } }]));
	process.exit(0);
}
process.exit(0);
`,
		{ mode: 0o755 }
	);
	const createArgs = async (object: string) =>
		(await fs.readFile(calls, 'utf8'))
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line) as string[])
			.find(([kind, verb]) => kind === object && verb === 'create') ?? [];
	const verbs = async () =>
		(await fs.readFile(calls, 'utf8'))
			.trim()
			.split('\n')
			.map((line) => (JSON.parse(line) as string[]).slice(0, 2).join(' '));
	const initOn = async () => (await fs.readFile(init, 'utf8').catch(() => 'false')) === 'true';
	return { bin, dir, created: createArgs, verbs, initOn };
}

const services = (bin: string, dir: string) =>
	Layer.mergeAll(
		Layer.succeed(Stack, { name: 'p2', stage: 'test', resources: {}, bindings: {}, actions: {} }),
		Layer.succeed(Stage, 'test'),
		Layer.succeed(AlchemyContext, { dotAlchemy: dir, dev: false, adopt: false })
	).pipe(Layer.provideMerge(dockerLive({ bin })), Layer.provideMerge(NodeServices.layer));

const WEB: ServiceProps = {
	name: 'web',
	image: 'example:1',
	memory: '1g',
	memorySwap: '0',
	init: true,
	logDriver: 'local',
	logOptions: { 'max-size': '20m', 'max-file': '5' },
	stopSignal: 'SIGTERM'
};

const serviceProvider = (bin: string, dir: string) =>
	Effect.gen(function* () {
		return yield* Service.Provider;
	}).pipe(Effect.provide(ServiceProvider().pipe(Layer.provideMerge(services(bin, dir)))));

afterAll(removeTempDirs);

describe('Docker service runtime options', () => {
	it('creates each task with its memory, swap, init, log and stop settings', async () => {
		const engine = await fakeEngine();
		await Effect.runPromise(
			Effect.gen(function* () {
				const provider = yield* serviceProvider(engine.bin, engine.dir);
				yield* provider.reconcile({
					id: 'Web',
					fqn: 'Web',
					instanceId: 'i1',
					news: WEB,
					olds: undefined,
					output: undefined,
					session: noopSession,
					bindings: []
				});
			}).pipe(Effect.provide(services(engine.bin, engine.dir)))
		);
		const args = (await engine.created('service')).join(' ');
		expect(args).toContain('--limit-memory 1g');
		expect(args).toContain('--memory-swap 0');
		expect(args).toContain('--init');
		expect(args).toContain('--log-driver local --log-opt max-size=20m --log-opt max-file=5');
		expect(args).toContain('--stop-signal SIGTERM');
	});

	it('updates a changed limit and a dropped init in place', async () => {
		const engine = await fakeEngine();
		const actions = await Effect.runPromise(
			Effect.gen(function* () {
				const { diff } = yield* serviceProvider(engine.bin, engine.dir);
				if (!diff) throw new Error('Docker.Service plans without a diff.');
				const plan = (news: ServiceProps) =>
					diff({
						id: 'Web',
						fqn: 'Web',
						instanceId: 'i1',
						news,
						olds: WEB,
						oldBindings: [],
						newBindings: [],
						output: undefined
					}).pipe(Effect.map((result) => result?.action ?? 'noop'));
				return [
					yield* plan({ ...WEB, memory: '2g' }),
					yield* plan({ ...WEB, init: false }),
					yield* plan(WEB)
				];
			}).pipe(Effect.provide(services(engine.bin, engine.dir)))
		);
		expect(actions).toEqual(['update', 'update', 'noop']);
	});

	it('turns init off on the running service', async () => {
		const engine = await fakeEngine();
		await Effect.runPromise(
			Effect.gen(function* () {
				const provider = yield* serviceProvider(engine.bin, engine.dir);
				const base = {
					id: 'Web',
					fqn: 'Web',
					instanceId: 'i1',
					session: noopSession,
					bindings: []
				};
				const output = yield* provider.reconcile({
					...base,
					news: WEB,
					olds: undefined,
					output: undefined
				});
				yield* provider.reconcile({ ...base, news: { ...WEB, init: false }, olds: WEB, output });
			}).pipe(Effect.provide(services(engine.bin, engine.dir)))
		);
		expect(await engine.initOn()).toBe(false);
		expect((await engine.verbs()).filter((verb) => verb !== 'service inspect')).toEqual([
			'service create',
			'service update'
		]);
	});
});

describe('Docker container annotations', () => {
	it('creates the container with its OCI annotations', async () => {
		const engine = await fakeEngine();
		const props: ContainerProps = {
			name: 'backend',
			image: 'example:1',
			annotations: { 'org.systemd.property.MemorySwapMax': 'uint64 0' }
		};
		await Effect.runPromise(
			Effect.gen(function* () {
				const provider = yield* Container.Provider;
				yield* provider.reconcile({
					id: 'Backend',
					fqn: 'Backend',
					instanceId: 'i1',
					news: props,
					olds: undefined,
					output: undefined,
					session: noopSession,
					bindings: []
				});
			}).pipe(
				Effect.provide(
					ContainerProvider().pipe(Layer.provideMerge(services(engine.bin, engine.dir)))
				)
			)
		);
		const args = await engine.created('container');
		expect(args.slice(args.indexOf('--annotation'), args.indexOf('--annotation') + 2)).toEqual([
			'--annotation',
			SWAP_ANNOTATION
		]);
	});
});
