import { vi } from 'vitest';
import type { SpawnedCommand, SpawnRequest } from '../../process/command-runner';
import { createDeploymentExecution, RequestStatusError } from '../../release/execution';
import { detectPlatform } from '../platform';
import { GUARD_COMMAND, runPreviewGuard } from '../preview-guard';
import type { PreviewManagement } from '../prune-previews';
import { confirmPreviewOwnership, deployConvex, type ConvexDeployment } from '../steps';
import { cliRequest, commandLabel, defaultReply, setupPreviewEnv, type Reply } from './execution';

export const BRANCH = 'current';

/**
 * Outputs copied from Convex CLI 1.51.0 (probe runs against a preview deploy
 * key). The CLI prints status and errors on stderr and values on stdout.
 */
export const cliOutput = {
	previewNotFound: (identifier: string): Reply => ({
		exitCode: 1,
		stderr: `✖ Error fetching POST  https://api.convex.dev/api/deployment/authorize_preview 404 Not Found: PreviewNotFound: Preview deployment ${identifier} not found: https://api.convex.dev/api/deployment/authorize_preview\n`
	}),
	dashboard: (name: string): Reply => ({ stdout: `https://dashboard.convex.dev/d/${name}\n` }),
	markerAbsent: (name: string): Reply => ({
		stderr: `✖ Environment variable "PREVIEW_GENERATION" not found (on preview deployment ${name})\n`
	}),
	value: (value: string): Reply => ({ stdout: `${value}\n` }),
	reconnected: (reply: Reply): Reply => ({
		...reply,
		stdout: `WebSocket closed with code 1006\nAttempting reconnect in 1208ms\nWebSocket reconnected at t=3.9s after disconnect due to closed with code 1006\n${reply.stdout ?? ''}`
	}),
	set: (variable: string, name: string): Reply => ({
		stderr: `✔ Successfully set ${variable} (on preview deployment ${name})\n`
	}),
	deploymentNotFound: (name: string): Reply => ({
		exitCode: 1,
		stderr: `✖ Error fetching POST  https://api.convex.dev/api/deployment/authorize_within_current_project 404 Not Found: DeploymentNotFound: The requested deployment ${name} does not exist: https://api.convex.dev/api/deployment/authorize_within_current_project\n`
	}),
	claimed: (identifier: string, name: string, cmd: string) =>
		[
			'▌ Deploying code to deployment:',
			`▌ [Preview] team:project:preview/${identifier} (dashboard: https://dashboard.convex.dev/t/team/project/${name})`,
			`▌ └─ https://${name}.eu-west-1.convex.cloud`,
			`- Running '${cmd}' with environment variables "CONVEX_URL" and "CONVEX_SITE_URL" set...`,
			''
		].join('\n'),
	cmdFailed: (cmd: string) => `✖ '${cmd}' failed\n`,
	deployed: (name: string) =>
		`✔ Deployed Convex functions to https://${name}.eu-west-1.convex.cloud\n`,
	pushToDeleted: (name: string) =>
		`✖ Error fetching POST  https://${name}.eu-west-1.convex.cloud/api/get_config_hashes 404 Not Found\n`
};

export type Effect =
	| 'lookup'
	| 'marker-read'
	| 'pushed-read'
	| 'marker-write'
	| 'claim'
	| 'delete'
	| 'push'
	| 'head-read'
	| 'setup';

interface Deployment {
	name: string;
	env: Map<string, string>;
	code: string | null;
	pushedBy: string[];
	deleted: boolean;
}

interface Hold {
	build: string;
	effect: Effect;
	occurrence: number;
	phase: 'before' | 'after';
	reached: PromiseWithResolvers<void>;
	released: PromiseWithResolvers<void>;
}

/** Every build of the model reaches each effect within milliseconds. */
const HOLD_DEADLINE_MS = 2_000;

function asyncChild(reply: Promise<Reply>): SpawnedCommand {
	const stream = async function* (pick: (reply: Reply) => string | undefined) {
		yield pick(await reply) ?? '';
	};
	return {
		stdout: stream((r) => r.stdout),
		stderr: stream((r) => r.stderr),
		exited: reply.then((r) => ({ exitCode: r.exitCode ?? 0, signal: null })),
		kill: () => true,
		release: () => {}
	};
}

function commitOf(env: NodeJS.ProcessEnv): string | null {
	return env.WORKERS_CI_COMMIT_SHA || env.CF_PAGES_COMMIT_SHA || env.VERCEL_GIT_COMMIT_SHA || null;
}

/**
 * The origin head and the Convex previews that concurrent builds of one branch
 * share, answered with the outputs of the installed CLI. The fake CLI runs the
 * real guard for `--cmd` between its claim and its push. A test holds a build
 * at any remote effect: a held write or delete applies when released, a read
 * held `before` reads when released, a read held `after` returns what it read
 * before the hold. A hold that its build does not reach rejects `reached` when
 * the build ends or after HOLD_DEADLINE_MS.
 */
export function previewModel(origin: string | null) {
	const state = {
		origin,
		originFails: false,
		reconnects: false,
		/** The URL the CLI hands `--cmd` in CONVEX_URL. */
		cmdUrl: (name: string) => `https://${name}.eu-west-1.convex.cloud`,
		previews: new Map<string, Deployment>(),
		deployments: new Map<string, Deployment>()
	};
	let created = 0;
	const holds: Hold[] = [];
	const counts = new Map<string, number>();
	const effects: Array<{ build: string; effect: Effect }> = [];

	function miss(entry: Hold, reason: string) {
		const reached = effects
			.filter(({ build }) => build === entry.build)
			.map(({ effect }) => effect);
		entry.reached.reject(
			new Error(
				`Build ${entry.build} missed hold ${entry.effect} #${entry.occurrence} (${entry.phase}) ${reason}; it reached [${reached.join(', ')}].`
			)
		);
		entry.released.resolve();
	}

	function hold(
		build: string,
		effect: Effect,
		{ occurrence = 1, phase = 'before' }: { occurrence?: number; phase?: 'before' | 'after' } = {}
	) {
		const entry: Hold = {
			build,
			effect,
			occurrence,
			phase,
			reached: Promise.withResolvers(),
			released: Promise.withResolvers()
		};
		holds.push(entry);
		const deadline = setTimeout(
			() => miss(entry, `within ${HOLD_DEADLINE_MS} ms`),
			HOLD_DEADLINE_MS
		);
		const settled = () => clearTimeout(deadline);
		entry.reached.promise.then(settled, settled);
		return { reached: entry.reached.promise, release: () => entry.released.resolve() };
	}

	async function at<T>(build: string, effect: Effect, apply: () => T): Promise<T> {
		const key = `${build}:${effect}`;
		const occurrence = (counts.get(key) ?? 0) + 1;
		counts.set(key, occurrence);
		effects.push({ build, effect });
		const held = holds.find(
			(entry) => entry.build === build && entry.effect === effect && entry.occurrence === occurrence
		);
		if (held?.phase === 'before') {
			held.reached.resolve();
			await held.released.promise;
		}
		const result = apply();
		if (held?.phase === 'after') {
			held.reached.resolve();
			await held.released.promise;
		}
		return result;
	}

	function create(identifier: string, marker?: string, code: string | null = null): Deployment {
		const deployment: Deployment = {
			name: `preview-${++created}`,
			env: new Map(marker ? [['PREVIEW_GENERATION', marker]] : []),
			code,
			pushedBy: code ? ['seed'] : [],
			deleted: false
		};
		state.deployments.set(deployment.name, deployment);
		state.previews.set(identifier, deployment);
		return deployment;
	}

	function live(name: string): Deployment | undefined {
		const deployment = state.deployments.get(name);
		return deployment && !deployment.deleted ? deployment : undefined;
	}

	function build(label: string, env: NodeJS.ProcessEnv) {
		const events: string[] = [];
		const commit = commitOf(env);

		async function respond(request: SpawnRequest): Promise<Reply> {
			const { args } = request;
			const option = (flag: string) => args[args.indexOf(flag) + 1] ?? '';
			if (request.command === 'git' && args.includes('--heads')) {
				return { stdout: state.origin ? `${state.origin}\trefs/heads/${BRANCH}\n` : '' };
			}
			if (request.command === 'git') {
				return at(label, 'head-read', () =>
					state.originFails
						? { exitCode: 128, stderr: 'fatal: unable to access origin' }
						: { stdout: state.origin ? `${state.origin}\t${args.at(-1)}\n` : '' }
				);
			}
			if (args[1] === 'dashboard') {
				const identifier = option('--preview-name');
				return at(label, 'lookup', () => {
					const deployment = state.previews.get(identifier);
					return deployment && !deployment.deleted
						? cliOutput.dashboard(deployment.name)
						: cliOutput.previewNotFound(identifier);
				});
			}
			if (args[1] === 'env' && args[2] === 'get' && args[3] === 'PREVIEW_GENERATION') {
				const name = option('--deployment-name');
				return at(label, 'marker-read', () => {
					const deployment = live(name);
					if (!deployment) return cliOutput.deploymentNotFound(name);
					const value = deployment.env.get('PREVIEW_GENERATION');
					const reply = value === undefined ? cliOutput.markerAbsent(name) : cliOutput.value(value);
					return state.reconnects ? cliOutput.reconnected(reply) : reply;
				});
			}
			if (args[1] === 'env' && args[2] === 'set' && args.includes('PREVIEW_GENERATION')) {
				const name = option('--deployment-name');
				return at(label, 'marker-write', () => {
					const deployment = live(name);
					if (!deployment) return cliOutput.deploymentNotFound(name);
					deployment.env.set('PREVIEW_GENERATION', required(args.at(-1)));
					return cliOutput.set('PREVIEW_GENERATION', name);
				});
			}
			if (args[1] === 'deploy') return deploy(request);
			if (args[0] === 'convex') {
				const name = option('--deployment-name');
				return at(label, 'setup', () => {
					const deployment = live(name);
					if (!deployment) return cliOutput.deploymentNotFound(name);
					if (args[1] === 'env' && args[2] === 'set') {
						deployment.env.set(required(args.at(-2)), required(args.at(-1)));
						return cliOutput.set(required(args.at(-2)), name);
					}
					const reply = defaultReply(request);
					if (args[1] === 'env' && args[2] === 'list') {
						return {
							stdout: required(reply.stdout).replace(
								/^SITE_URL=.*$/m,
								`SITE_URL=${deployment.env.get('SITE_URL') ?? ''}`
							)
						};
					}
					return reply;
				});
			}
			return defaultReply(request);
		}

		async function deploy(request: SpawnRequest): Promise<Reply> {
			const { args } = request;
			const destructive = args.includes('--preview-create');
			const identifier =
				args[args.indexOf(destructive ? '--preview-create' : '--preview-name') + 1]!;
			const target = await at(label, 'claim', () => {
				const current = state.previews.get(identifier);
				if (current && !current.deleted && !destructive) return current;
				if (current && destructive) current.deleted = true;
				return create(identifier);
			});
			const cmd = args[args.indexOf('--cmd') + 1];
			let stderr = cliOutput.claimed(identifier, target.name, cmd ?? GUARD_COMMAND);
			if (cmd) {
				const guard = createDeploymentExecution({
					env: {
						...request.env,
						CONVEX_URL: state.cmdUrl(target.name),
						CONVEX_SITE_URL: `https://${target.name}.eu-west-1.convex.site`
					},
					runner: { spawn }
				});
				const exitCode = await runPreviewGuard(guard, (line) => {
					stderr += `${line}\n`;
				});
				if (exitCode !== 0) return { exitCode: 1, stderr: stderr + cliOutput.cmdFailed(cmd) };
			}
			return at(label, 'push', () => {
				if (!live(target.name))
					return { exitCode: 1, stderr: stderr + cliOutput.pushToDeleted(target.name) };
				target.code = commit;
				target.pushedBy.push(label);
				return { stderr: stderr + cliOutput.deployed(target.name) };
			});
		}

		const spawn = vi.fn((request: SpawnRequest) => {
			events.push(commandLabel(request));
			return asyncChild(respond(cliRequest(request)));
		});
		const management: PreviewManagement = {
			list: vi.fn(async () => {
				throw new Error('The protocol lists no previews.');
			}),
			remove: vi.fn(async (_token: string, name: string) =>
				at(label, 'delete', () => {
					const deployment = live(name);
					if (!deployment) throw new RequestStatusError(404);
					deployment.deleted = true;
				})
			),
			read: vi.fn(async (_token: string, name: string) =>
				at(label, 'pushed-read', () => {
					const deployment = live(name);
					return deployment ? { pushed: deployment.pushedBy.length > 0 } : null;
				})
			)
		};
		const controller = new AbortController();
		const execution = createDeploymentExecution({
			env,
			signal: controller.signal,
			runner: { spawn, sleep: async () => {} }
		});

		/** deployConvex, the preview setup and the final check, as `deploy.ts` runs them. */
		async function runBuild(): Promise<ConvexDeployment> {
			const platform = detectPlatform(env);
			const deployment = await deployConvex(platform, execution, { management });
			await setupPreviewEnv(deployment, platform, execution);
			await confirmPreviewOwnership(deployment, platform, execution);
			return deployment;
		}

		return {
			label,
			env,
			events,
			spawn,
			management,
			execution,
			abort: () => controller.abort(),
			run: () => {
				const running = runBuild();
				const ended = () => {
					for (const entry of holds.filter(({ build }) => build === label)) {
						miss(entry, 'before it ended');
					}
				};
				running.then(ended, ended);
				return running;
			},
			removed: () => vi.mocked(management.remove).mock.calls.map(([, name]) => name),
			deploys: () => events.filter((event) => event.startsWith('bun x convex deploy'))
		};
	}

	/** The effects a build passed, in order, with their occurrence. */
	function trace(label: string): Array<{ effect: Effect; occurrence: number }> {
		const seen = new Map<Effect, number>();
		return effects
			.filter((entry) => entry.build === label)
			.map(({ effect }) => {
				const occurrence = (seen.get(effect) ?? 0) + 1;
				seen.set(effect, occurrence);
				return { effect, occurrence };
			});
	}

	return {
		state,
		hold,
		build,
		trace,
		create: (marker?: string, code: string | null = null) => create(BRANCH, marker, code),
		current: () => {
			const deployment = state.previews.get(BRANCH);
			return deployment && !deployment.deleted ? deployment : undefined;
		},
		liveCount: () => [...state.deployments.values()].filter((d) => !d.deleted).length
	};
}

function required<T>(value: T | undefined): T {
	if (value === undefined) throw new Error('Missing argument in the fake CLI');
	return value;
}

export type PreviewModel = ReturnType<typeof previewModel>;
export type ModelBuild = ReturnType<PreviewModel['build']>;
