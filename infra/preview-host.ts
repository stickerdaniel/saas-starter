import { execFileSync, spawnSync } from 'node:child_process';
import { dockerHost } from './infra-revision.ts';
import { PRODUCT } from './product.ts';
import { hostPullRequest } from './stage.ts';

const KINDS = ['service', 'container', 'volume', 'image'] as const;

type Kind = (typeof KINDS)[number];

export interface HostObject {
	readonly kind: Kind;
	readonly name: string;
	readonly changedAt?: string;
}

const LIST: Readonly<Record<Kind, readonly string[]>> = {
	service: ['service', 'ls', '--format', '{{.Name}}'],
	container: ['ps', '--all', '--format', '{{.Names}}'],
	volume: ['volume', 'ls', '--format', '{{.Name}}'],
	image: ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}']
};

const CHANGED_AT: Readonly<Record<Exclude<Kind, 'image'>, string>> = {
	service: '{{.Spec.Name}} {{json .UpdatedAt}}',
	container: '{{.Name}} {{json .Created}}',
	volume: '{{.Name}} {{json .CreatedAt}}'
};

const REMOVE: Readonly<Record<Kind, readonly string[]>> = {
	service: ['service', 'rm'],
	container: ['rm', '--force'],
	volume: ['volume', 'rm'],
	image: ['image', 'rm']
};

const VANISHED = /no such (service|container|volume|object)/i;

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
			const [name, changedAt] = line.split(' ') as [string, string];
			return { kind, name: name.replace(/^\//, ''), changedAt: JSON.parse(changedAt) as string };
		});
	});
}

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

export const pullRequestStages = (objects: readonly HostObject[]) =>
	objects
		.map(({ name }) =>
			name
				.slice(PRODUCT.name.length + 1)
				.split('-')
				.slice(0, 3)
				.join('-')
		)
		.filter((stage) => hostPullRequest(stage) !== undefined);
