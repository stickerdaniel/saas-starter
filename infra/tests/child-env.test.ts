import * as os from 'node:os';
import { NodeServices } from '@effect/platform-node';
import { type Build, BuildProvider } from 'alchemy/Command/Build';
import { CommandExecutorLive } from 'alchemy/Command/Command';
import { type Exec, ExecProvider } from 'alchemy/Command/Exec';
import * as Provider from 'alchemy/Provider';
import { afterAll, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import { buildEnvFor } from '../app.ts';
import { gateEnv } from '../credentials.ts';
import { deploy, type EntryDeps } from '../deploy.ts';
import { webImageEnv } from '../targets/docker.ts';
import { envProbe, removeTempDirs, tempDir } from './temp-dirs.ts';

const SHA = 'c'.repeat(40);
const RUN_KEY = 'prod:team|run-key-value';
const SENTRY_UPLOAD = 'sentry-upload-token';

const CREDENTIALS = [
	'CLOUDFLARE_API_TOKEN',
	'CLOUDFLARE_API_KEY',
	'CLOUDFLARE_EMAIL',
	'CLOUDFLARE_ACCOUNT_EMAIL',
	'CLOUDFLARE_ACCESS_CLIENT_ID',
	'CLOUDFLARE_ACCESS_CLIENT_SECRET',
	'CONVEX_ACCESS_TOKEN',
	'CF_API_TOKEN',
	'CF_PURGE_TOKEN',
	'CF_ACCESS_CLIENT_ID',
	'CF_ACCESS_CLIENT_SECRET',
	'CONVEX_MANAGEMENT_TOKEN',
	'CONVEX_DEPLOY_KEY',
	'CONVEX_PREVIEW_DEPLOY_KEY',
	'CONVEX_SELF_HOSTED_ADMIN_KEY',
	'CONVEX_INSTANCE_SECRET',
	'CONVEX_POSTGRES_URL',
	'DEPLOY_SSH_KEY',
	'DEPLOY_SSH_GATE',
	'GITHUB_TOKEN',
	'GH_TOKEN',
	'TOLGEE_API_KEY'
];
const RUNTIME_ONLY = ['CONVEX_INTERNAL_URL', 'AUTH_E2E_TEST_SECRET'];
const PROVIDER_CREDENTIALS = ['CLOUDFLARE_API_TOKEN', 'CONVEX_ACCESS_TOKEN'];
const PROBED = [
	...CREDENTIALS,
	...RUNTIME_ONLY,
	'SENTRY_AUTH_TOKEN',
	'CLOUDFLARE_BUILD',
	'PUBLIC_CONVEX_URL'
];

afterAll(removeTempDirs);

const sentinel = (name: string) => `${name.toLowerCase()}-sentinel`;
const PARENT = Object.fromEntries(
	[...CREDENTIALS, ...RUNTIME_ONLY].map((name) => [name, sentinel(name)])
);

const sentinelsIn = (env: Record<string, string | undefined>, names = Object.keys(PARENT)) =>
	names.filter((name) => env[name] === sentinel(name));

interface Run {
	readonly command: readonly string[];
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
}

async function entryRuns(): Promise<{ alchemy: Run }> {
	const runs: Run[] = [];
	const deps: EntryDeps = {
		env: {
			...process.env,
			...PARENT,
			SENTRY_AUTH_TOKEN: SENTRY_UPLOAD,
			WORKERS_SUBDOMAIN: 'zone',
			CONVEX_PROJECT_ID: '7'
		},
		now: () => Date.UTC(2026, 11, 6, 12),
		checkedOutSha: () => SHA,
		engineObjects: () => [],
		engineHas: () => true,
		pullRequest: async () => ({ open: true, headSha: SHA }),
		remoteTip: async () => SHA,
		liveRelease: async () => undefined,
		contains: () => true,
		run: async (command, options) => {
			runs.push({ command, ...options });
			return 0;
		},
		log: () => {}
	};
	expect(await deploy(['--stage', 'pr-7'], deps, (_kind, platformUrl) => platformUrl)).toBe(0);
	const [alchemy] = runs;
	if (!alchemy) throw new Error('The entry started no child.');
	return { alchemy };
}

async function asDeployProcess<T>(env: NodeJS.ProcessEnv, run: () => Promise<T>): Promise<T> {
	const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
	Object.assign(process.env, env);
	try {
		return await run();
	} finally {
		for (const [name, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

const runGate = (command: string, env: Record<string, unknown>) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const provider = yield* Provider.Provider<Exec>('Command.Exec');
			yield* provider.reconcile({
				news: { command, cwd: os.tmpdir(), memo: false, env },
				session: { note: () => Effect.void }
			} as unknown as Parameters<typeof provider.reconcile>[0]);
		}).pipe(
			Effect.provide(
				ExecProvider().pipe(Layer.provide(CommandExecutorLive()), Layer.provide(NodeServices.layer))
			)
		) as Effect.Effect<void>
	);

const runBuild = (command: string, env: Record<string, unknown>, cwd: string) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const provider = yield* Provider.Provider<Build>('Command.Build');
			yield* provider.reconcile({
				news: { command, cwd, outdir: '.', memo: false, env },
				session: { note: () => Effect.void }
			} as unknown as Parameters<typeof provider.reconcile>[0]);
		}).pipe(
			Effect.provide(
				BuildProvider().pipe(
					Layer.provide(CommandExecutorLive()),
					Layer.provide(NodeServices.layer)
				)
			)
		) as Effect.Effect<void>
	);

describe('credentials of the deploy process', () => {
	it('reach Alchemy without the entry ones', async () => {
		const { alchemy } = await entryRuns();
		for (const name of ['TOLGEE_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN'])
			expect(alchemy.env[name]).toBe('');
		for (const name of PROVIDER_CREDENTIALS) expect(alchemy.env[name]).toBe(sentinel(name));
	});

	it('reach no gate that the installed Command.Exec starts, which gets its run key alone', async () => {
		const { alchemy } = await entryRuns();
		const dump = await envProbe(PROBED);
		await asDeployProcess(alchemy.env, () =>
			runGate(dump.command, gateEnv(Redacted.make(RUN_KEY)))
		);
		const seen = await dump.read();
		expect(sentinelsIn(seen, CREDENTIALS)).toEqual([]);
		expect(seen.CONVEX_DEPLOY_KEY).toBe(RUN_KEY);
	});

	it('reach no prebuilt web image check, Sentry token included', async () => {
		const { alchemy } = await entryRuns();
		const dump = await envProbe(PROBED);
		await asDeployProcess(alchemy.env, () =>
			runGate(
				dump.command,
				webImageEnv(
					`registry.example.test/web@sha256:${'a'.repeat(64)}`,
					SHA,
					'host=ssh://deploy@app.example.test'
				)
			)
		);
		const seen = await dump.read();
		expect(sentinelsIn(seen, CREDENTIALS)).toEqual([]);
		expect(seen.SENTRY_AUTH_TOKEN).toBe('');
	});

	it('reach no build child, which keeps its Sentry upload and gets no runtime-only value', async () => {
		const { alchemy } = await entryRuns();
		const dump = await envProbe(PROBED);
		const cwd = await tempDir('build-');
		const input = {
			build: 'production',
			origin: 'https://app.example.test',
			sha: SHA,
			convex: { url: 'https://stage.convex.cloud', siteUrl: 'https://stage.convex.site' }
		} as const;
		await asDeployProcess(alchemy.env, () => runBuild(dump.command, buildEnvFor(input), cwd));
		const seen = await dump.read();
		expect(sentinelsIn(seen)).toEqual([]);
		for (const name of RUNTIME_ONLY) expect(seen[name]).toBe('');
		expect(seen).toMatchObject({
			SENTRY_AUTH_TOKEN: SENTRY_UPLOAD,
			CONVEX_DEPLOY_KEY: '',
			CLOUDFLARE_BUILD: 'production',
			PUBLIC_CONVEX_URL: 'https://stage.convex.cloud'
		});
	}, 120_000);
});
