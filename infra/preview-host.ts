import { execFileSync, spawnSync } from 'node:child_process';
import { dockerHost } from './infra-revision.ts';
import { PRODUCT } from './product.ts';
import { hostPullRequest, sharedHostWeb, type Stage } from './stage.ts';

const KINDS = ['service', 'container', 'volume', 'image'] as const;

type Kind = (typeof KINDS)[number];

export interface HostObject {
	readonly kind: Kind;
	readonly name: string;
	readonly changedAt?: string;
	readonly slot?: string;
}

const LIST: Readonly<Record<Kind, readonly string[]>> = {
	service: ['service', 'ls', '--format', '{{.Name}}'],
	container: ['ps', '--all', '--format', '{{.Names}}'],
	volume: ['volume', 'ls', '--format', '{{.Name}}'],
	image: ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}']
};

const CHANGED_AT: Readonly<Record<Exclude<Kind, 'image'>, string>> = {
	service:
		'{{.Spec.Name}} {{json .UpdatedAt}}{{range .Spec.TaskTemplate.Networks}}{{range .Aliases}} {{.}}{{end}}{{end}}',
	container:
		'{{.Name}} {{json .Created}}{{range .NetworkSettings.Networks}}{{range .Aliases}} {{.}}{{end}}{{end}}',
	volume: '{{.Name}} {{json .CreatedAt}}'
};

const REMOVE: Readonly<Record<Kind, readonly string[]>> = {
	service: ['service', 'rm'],
	container: ['rm', '--force'],
	volume: ['volume', 'rm'],
	image: ['image', 'rm']
};

const CLOCK = ['info', '--format', '{{json .SystemTime}}'];

const OLDER_THAN_A_DAY = ['--force', '--filter', 'until=24h'];

const PRUNE = [
	['image', 'prune', '--all', ...OLDER_THAN_A_DAY],
	['builder', 'prune', ...OLDER_THAN_A_DAY]
];

const VANISHED = /no such (service|container|volume|object)/i;

const SLOT_ALIAS = new RegExp(`^${PRODUCT.name}-(slot-[1-9]\\d*)-(?:web|backend)$`);

const SLOTS = Array.from({ length: PRODUCT.preview.maxStages }, (_, index) => `slot-${index + 1}`);

const lines = (text: string) => text.split('\n').filter(Boolean);

function read(endpoint: string, args: readonly string[]): string[] {
	const { error, status, stdout, stderr } = spawnSync(
		'docker',
		['-H', dockerHost(endpoint), ...args],
		{ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
	);
	if (error) throw error;
	const failures = lines(stderr);
	if (status !== 0 && !(failures.length > 0 && failures.every((line) => VANISHED.test(line))))
		throw new Error(`docker ${args.slice(0, 2).join(' ')} exited with ${status}: ${stderr.trim()}`);
	return lines(stdout);
}

export function engineObjects(endpoint: string): HostObject[] {
	return KINDS.flatMap((kind): HostObject[] => {
		const names = read(endpoint, LIST[kind]).filter((name) => name.startsWith(`${PRODUCT.name}-`));
		if (kind === 'image') return names.map((name) => ({ kind, name }));
		if (names.length === 0) return [];
		return read(endpoint, [kind, 'inspect', '--format', CHANGED_AT[kind], ...names]).map((line) => {
			const [name, changedAt, ...aliases] = line.split(' ') as [string, string, ...string[]];
			const slot = aliases.flatMap((alias) => SLOT_ALIAS.exec(alias)?.[1] ?? [])[0];
			return {
				kind,
				name: name.replace(/^\//, ''),
				changedAt: JSON.parse(changedAt) as string,
				...(slot && { slot })
			};
		});
	});
}

export const engineTime = (endpoint: string): number =>
	Date.parse(JSON.parse(read(endpoint, CLOCK).join('')) as string);

export const pruneEngine = (endpoint: string): number =>
	Math.max(
		...PRUNE.map(
			(args) =>
				spawnSync('docker', ['-H', dockerHost(endpoint), ...args], {
					stdio: ['ignore', 'inherit', 'inherit']
				}).status ?? 1
		)
	);

export function removeObject(endpoint: string, { kind, name }: HostObject): void {
	spawnSync('docker', ['-H', dockerHost(endpoint), ...REMOVE[kind], name], {
		stdio: ['ignore', 'inherit', 'inherit']
	});
}

export function connectEngine(name: string, endpoint: string): void {
	if (spawnSync('docker', ['context', 'inspect', name], { stdio: 'ignore' }).status === 0) return;
	execFileSync('docker', ['context', 'create', name, '--docker', endpoint], {
		stdio: ['ignore', 'inherit', 'inherit']
	});
}

export const stageObjects = (objects: readonly HostObject[], stage: string) =>
	objects.filter(({ name }) => name.startsWith(`${PRODUCT.name}-${stage}-`));

export const pullRequestStages = (objects: readonly HostObject[]) => [
	...new Set(
		objects
			.map(({ name }) =>
				name
					.slice(PRODUCT.name.length + 1)
					.split('-')
					.slice(0, 3)
					.join('-')
			)
			.filter((stage) => hostPullRequest(stage) !== undefined)
	)
];

export function lastChange(objects: readonly HostObject[], stage: string): number | undefined {
	const times = stageObjects(objects, stage).flatMap(({ changedAt }) =>
		changedAt ? [Date.parse(changedAt)] : []
	);
	return times.length > 0 ? Math.max(...times) : undefined;
}

export type Claim = { readonly slot: string | undefined } | { readonly refusal: string };

const NO_SLOT: Claim = { slot: undefined };

export function claimSlot(
	stage: Pick<Stage, 'name' | 'web' | 'pullRequest'>,
	engineObjects: (endpoint: string) => readonly HostObject[]
): Claim {
	const web = sharedHostWeb(stage);
	if (!web || stage.pullRequest === null) return NO_SLOT;
	const objects = engineObjects(web.endpoint);
	const own = new Set(stageObjects(objects, stage.name));
	const others = pullRequestStages(objects).filter((name) => name !== stage.name);
	const usable = SLOTS.filter(
		(slot) => !objects.some((object) => object.slot === slot && !own.has(object))
	);
	const held = usable.find((slot) => [...own].some((object) => object.slot === slot));
	const slot = held ?? (others.length < SLOTS.length ? usable[0] : undefined);
	return slot ? { slot } : { refusal: refusal(stage.name, objects, others) };
}

function refusal(stage: string, objects: readonly HostObject[], others: readonly string[]): string {
	const holders = others
		.map((name) => ({
			name,
			slot: stageObjects(objects, name).find((object) => object.slot)?.slot,
			changed: lastChange(objects, name)
		}))
		.sort((a, b) => (a.changed ?? 0) - (b.changed ?? 0))
		.map(
			({ name, slot, changed }) =>
				`${name} ${slot ? `on ${slot}` : 'without an address'} (${changed === undefined ? 'no recorded change' : `last changed ${new Date(changed).toISOString()}`})`
		);
	return (
		`Stage ${stage} is not deployed: all ${SLOTS.length} addresses of the preview host are taken. ` +
		`Oldest first: ${holders.join(', ')}. ` +
		'Close a pull request, or dispatch Preview Cleanup with expire-after-days. The next push tries again.'
	);
}
