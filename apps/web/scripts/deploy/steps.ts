import fs from 'fs';
import { normalizeSiteOrigin } from '../../src/lib/config/origin';
import { validateConvexEnvironment } from '../validate-convex-env';
import { required } from '@repo/tooling/src/required.ts';
import { readBranchHead } from './branch-head';
import {
	checkAborted,
	createDeploymentExecution,
	DeploymentError,
	RequestStatusError,
	requireCommand,
	throwIfStopped,
	type DeploymentExecution
} from './execution';
import type { PlatformContext } from './platform';
import {
	buildGeneration,
	decide,
	GENERATION_ENV,
	GUARD_COMMAND,
	GUARD_REFUSAL,
	observePreview,
	readMarker,
	type Generation,
	type MarkerRead
} from './preview-guard';
import {
	applyPreviewPrune,
	normalizeIdentifier,
	planPreviewPrune,
	previewManagement,
	type PreviewManagement
} from './prune-previews';
import { colors, stripAnsi } from './utils';

export interface ConvexDeployment {
	/** Full URL subdomain including region (e.g., "curious-lark-703.eu-west-1") */
	urlSlug: string | null;
	/** Deployment name only, used for --deployment-name CLI flag (e.g., "curious-lark-703") */
	name: string | null;
	/** The preview generation the final check expects on the preview. */
	generation?: Generation;
}

export async function prepareAiChatHistory(
	deployment: ConvexDeployment,
	execution = createDeploymentExecution()
): Promise<void> {
	if (!deployment.name)
		throw new DeploymentError(
			'configuration',
			'AI history migration requires the deployed Convex target.'
		);
	for (let attempt = 0; attempt < 40; attempt++) {
		checkAborted(execution.signal);
		const result = await execution.run({
			command: 'bunx',
			args: [
				'convex',
				'run',
				'--deployment-name',
				deployment.name,
				`aiChat/activityMigration:${attempt === 0 ? 'start' : 'status'}`
			],
			output: 'capture'
		});
		requireCommand(result, 'AI history migration preflight failed.');
		let progress: { version?: number; status?: string; processed?: number } | null;
		try {
			progress = JSON.parse(stripAnsi(result.stdout));
		} catch {
			throw new DeploymentError(
				'configuration',
				'AI history migration returned unreadable progress.'
			);
		}
		if (
			progress?.version !== 1 ||
			!['running', 'complete'].includes(progress.status ?? '') ||
			typeof progress.processed !== 'number' ||
			!Number.isInteger(progress.processed) ||
			progress.processed < 0
		) {
			throw new DeploymentError(
				'configuration',
				'AI history migration returned incompatible progress.'
			);
		}
		if (progress.status === 'complete') {
			console.log(`AI history activity migration complete (${progress.processed} rows)`);
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	throw new DeploymentError(
		'configuration',
		'AI history migration has not completed; retry this deployment after it finishes.'
	);
}

function convexDeployEnvironment(
	platform: PlatformContext,
	env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
	const deployEnv = { ...env };
	if (deployEnv.CF_PAGES_BRANCH === '') deployEnv.CF_PAGES_BRANCH = undefined;

	const productionBranch = env.PRODUCTION_BRANCH || 'main';
	if (
		platform.platform === 'cloudflare' &&
		platform.environment === 'production' &&
		!platform.isPreview &&
		platform.gitRef !== null &&
		platform.gitRef === productionBranch
	) {
		if (deployEnv.CF_PAGES) deployEnv.CF_PAGES_BRANCH = 'main';
		if (deployEnv.WORKERS_CI) deployEnv.WORKERS_CI_BRANCH = 'main';
	}

	return deployEnv;
}

/** Sync translations with Tolgee (optional, skipped without TOLGEE_API_KEY). */
export async function syncTranslations(
	platform: PlatformContext,
	execution = createDeploymentExecution()
): Promise<void> {
	checkAborted(execution.signal);
	if (!execution.env.TOLGEE_API_KEY) {
		console.log(
			`${colors.yellow}TOLGEE_API_KEY not set, skipping Tolgee sync (using committed translations)${colors.reset}`
		);
		return;
	}
	const tags =
		platform.environment === 'production'
			? ['--tag', 'production', '--untag', 'preview']
			: platform.isPreview
				? ['--tag', 'preview']
				: null;
	if (tags) {
		console.log(`Tagging ${platform.environment} keys...`);
		requireCommand(
			await execution.run({
				command: 'tolgee',
				args: ['tag', '--filter-extracted', ...tags],
				output: 'inherit'
			}),
			'Tolgee tagging failed.'
		);
	} else {
		console.log(`${colors.yellow}Unknown environment, skipping tagging${colors.reset}`);
	}
	console.log('Pulling latest translations...');
	requireCommand(
		await execution.run({ command: 'tolgee', args: ['pull'], output: 'inherit' }),
		'Tolgee pull failed.'
	);
}

/** Production owns its capability profile before pre-deployment validation. */
export async function setProductionCapabilityProfile(
	platform: PlatformContext,
	execution = createDeploymentExecution()
): Promise<void> {
	if (platform.environment !== 'production' || platform.isPreview) return;
	console.log('Setting Convex capability profile to production...');
	requireCommand(
		await execution.run({
			command: 'bunx',
			args: ['convex', 'env', 'set', 'CAPABILITY_PROFILE', 'production', '--prod'],
			output: 'inherit'
		}),
		'Failed to set the production capability profile.'
	);
}

/** Validate in-process: no nested CLI/runner process group or second logging boundary. */
export async function validateConvexEnv(
	platform: PlatformContext,
	deployment?: ConvexDeployment,
	execution = createDeploymentExecution()
): Promise<void> {
	checkAborted(execution.signal);
	if (platform.environment === 'production') {
		console.log('Checking required Convex environment variables (production)...');
		await validateConvexEnvironment(['--prod'], 'production', execution);
	} else if (platform.isPreview && deployment?.name) {
		console.log('Checking required Convex environment variables (preview)...');
		await validateConvexEnvironment(['--deployment-name', deployment.name], 'preview', execution);
	} else if (!platform.isPreview) {
		console.log(
			`${colors.yellow}Unknown environment: ${platform.environment}, skipping env var check${colors.reset}`
		);
	}
}

const MAX_RECOVERY_ATTEMPTS = 3;
const MAX_DEPLOY_EXECUTIONS = MAX_RECOVERY_ATTEMPTS + 1;
const POST_PRUNE_DELAY_MS = 10_000;
const FINAL_CHECK_TRIES = 3;

/** A failed or partially unparseable remote listing must never authorize deletion. */
async function fetchLiveBranches(execution: DeploymentExecution): Promise<Set<string> | null> {
	const result = await execution.run({ command: 'git', args: ['ls-remote', '--heads', 'origin'] });
	throwIfStopped(result);
	if (!result.ok) return null;
	const live = new Set<string>();
	for (const line of result.stdout.trim().split('\n')) {
		if (!line) continue;
		const branch = line.match(/^(?:[0-9a-f]{40}|[0-9a-f]{64})\s+refs\/heads\/(.+)$/)?.[1];
		if (!branch || !normalizeIdentifier(branch)) return null;
		live.add(normalizeIdentifier(branch));
	}
	return live;
}

export interface PreviewRecovery {
	management?: PreviewManagement;
	now?: () => number;
	protectedBranches?: ReadonlySet<string>;
	protectedDeployments?: ReadonlySet<string>;
	currentDeployment?: string | null;
}

// The CLI retries a 404 from the deployment for about 30 seconds, then prints
// `Error fetching POST https://<name>.convex.cloud/api/... 404 Not Found`.
const DELETED_TARGET = /https:\/\/[^\s/]+\.convex\.cloud\/\S* 404 Not Found|\bDeploymentNotFound\b/;
const PUSH_COLLISION =
	/Environment variables have changed during push|Schema was overwritten by another push\.|Schema or environment variables changed during push/;
const CONVEX_CLOUD_URL = /https:\/\/(([a-z0-9-]+)(?:\.[a-z0-9-]+)*)\.convex\.cloud/g;
const DEPLOYED_LINE = /Deployed Convex functions to (\S+)/g;
const DEPLOYMENT_URL = /^https:\/\/(([a-z0-9-]+)(?:\.[a-z0-9-]+)?)\.convex\.cloud\/?$/;
const PREVIEW_DEPLOY_KEY = /^preview:[^:|]+:[^:|]+\|.+$/;

/** Throws once origin names another commit as the head of `branch`. */
async function requireBranchHead(
	branch: string,
	generation: Generation,
	execution: DeploymentExecution
): Promise<void> {
	const head = await readBranchHead(branch, generation.commit, execution);
	console.log(`Head of ${branch} on origin: ${head}`);
	if (head === 'other') {
		throw new DeploymentError(
			'superseded',
			`Another commit is the head of ${branch} on origin; this build leaves the preview to that commit's build.`
		);
	}
}

async function deletePreview(
	name: string,
	execution: DeploymentExecution,
	management: PreviewManagement
): Promise<void> {
	console.log(`Deleting Convex preview ${name}...`);
	try {
		await management.remove(previewKeyOf(execution), name, execution);
	} catch (error) {
		if (!(error instanceof RequestStatusError && error.status === 404)) throw error;
	}
}

function previewKeyOf(execution: DeploymentExecution): string {
	return required(execution.env.CONVEX_PREVIEW_DEPLOY_KEY, 'CONVEX_PREVIEW_DEPLOY_KEY');
}

/** Steps 1 to 3 of an attempt: observe the branch preview, read the head, delete a stale preview. */
async function preparePreviewClaim(
	branch: string,
	generation: Generation,
	attempt: number,
	execution: DeploymentExecution,
	management: PreviewManagement
): Promise<void> {
	const observation = await observePreview(branch, execution, (name) =>
		management.read(previewKeyOf(execution), name, execution)
	);
	console.log(
		observation.kind === 'none'
			? `No Convex preview for ${branch}.`
			: `Convex preview ${observation.name}: ${
					observation.kind === 'marked'
						? `marked ${observation.generation.value}`
						: observation.pushed
							? 'unmarked, pushed'
							: 'unmarked, never pushed'
				}`
	);
	await requireBranchHead(branch, generation, execution);
	const decision = decide(observation, generation, attempt);
	if (decision.kind === 'superseded') throw new DeploymentError('superseded', decision.reason);
	if (decision.kind === 'delete') await deletePreview(decision.name, execution, management);
}

async function prunePreviewForQuota(
	platform: PlatformContext,
	execution: DeploymentExecution,
	recovery: PreviewRecovery,
	management: PreviewManagement,
	credentials: { token: string; projectId: string },
	round: number
): Promise<void> {
	checkAborted(execution.signal);
	// Re-read both snapshots before every round; don't keep deleting from a stale list.
	const liveBranches = await fetchLiveBranches(execution);
	if (liveBranches === null) {
		throw new DeploymentError(
			'prune_blocked',
			'Preview quota recovery blocked: live branches are unknown.'
		);
	}
	const previews = await management.list(credentials.token, credentials.projectId, execution);
	const plan = planPreviewPrune({
		projectId: credentials.projectId,
		previews,
		currentBranch: platform.gitRef,
		currentDeployment: recovery.currentDeployment,
		liveBranches,
		protectedBranches: new Set([
			execution.env.PRODUCTION_BRANCH || 'main',
			...(recovery.protectedBranches ?? [])
		]),
		protectedDeployments: recovery.protectedDeployments,
		now: (recovery.now ?? Date.now)()
	});
	if (plan.kind === 'no_candidate') {
		throw new DeploymentError('prune_blocked', `Preview quota recovery blocked: ${plan.reason}.`);
	}
	const applied = await applyPreviewPrune(plan, {
		token: credentials.token,
		projectId: credentials.projectId,
		remove: management.remove,
		signal: execution.signal,
		timeoutMs: execution.timeoutMs
	});
	console.log(`[${round}/${MAX_RECOVERY_ATTEMPTS}] Pruned preview: ${applied.pruned}`);
	console.log(`Waiting ${POST_PRUNE_DELAY_MS / 1000}s for Convex quota propagation...`);
	await execution.sleep(POST_PRUNE_DELAY_MS);
}

function firstTarget(output: string): ConvexDeployment {
	const first = output.matchAll(CONVEX_CLOUD_URL).next().value;
	return { urlSlug: first?.[1] ?? null, name: first?.[2] ?? null };
}

/**
 * The deployment of the CLI's success line. Every other convex.cloud URL of the
 * output must name the same host.
 */
function pushedTarget(output: string): ConvexDeployment {
	const urls = new Set([...output.matchAll(DEPLOYED_LINE)].map((match) => match[1]));
	const [url] = urls;
	if (urls.size !== 1 || !url) {
		throw new DeploymentError(
			'configuration',
			`The Convex deploy output holds ${urls.size} success lines; this build cannot tell its deployment.`
		);
	}
	const target = url.match(DEPLOYMENT_URL);
	if (!target?.[1] || !target[2]) {
		throw new DeploymentError('configuration', `The Convex deploy succeeded on a malformed URL.`);
	}
	const urlSlug = target[1];
	if ([...output.matchAll(CONVEX_CLOUD_URL)].some((match) => match[1] !== urlSlug)) {
		throw new DeploymentError(
			'configuration',
			`The Convex deploy output names another deployment URL than ${urlSlug}.convex.cloud.`
		);
	}
	return { urlSlug, name: target[2] };
}

/**
 * Deploys the Convex functions, with up to four `convex deploy` executions per
 * build. A preview build of a branch claims the branch preview without deleting
 * it, after it deleted a preview of another generation by its observed name;
 * the `--cmd` guard marks the preview with this build's generation or refuses
 * it before the push. A refusal, a deleted target or a push collision starts a
 * new attempt. A preview quota error prunes one preview, waits, and retries.
 */
export async function deployConvex(
	platform: PlatformContext,
	execution = createDeploymentExecution(),
	recovery: PreviewRecovery = {}
): Promise<ConvexDeployment> {
	checkAborted(execution.signal);
	const branch = platform.isPreview ? platform.gitRef : null;
	const args = ['convex', 'deploy'];
	if (platform.isPreview) {
		const previewKey = execution.env.CONVEX_PREVIEW_DEPLOY_KEY;
		if (branch && !PREVIEW_DEPLOY_KEY.test(previewKey ?? '')) {
			throw new DeploymentError(
				'configuration',
				'CONVEX_PREVIEW_DEPLOY_KEY must be a Convex preview deploy key (preview:<team>:<project>|<key>).'
			);
		}
		if (previewKey) {
			execution.env.CONVEX_DEPLOY_KEY = previewKey;
			console.log('Using Convex preview deploy key');
		} else if (execution.env.CONVEX_DEPLOY_KEY) {
			throw new DeploymentError(
				'configuration',
				'CONVEX_PREVIEW_DEPLOY_KEY not set for preview build — would deploy to production. Aborting.'
			);
		}
	}
	const generation = branch ? buildGeneration(execution.env, platform.siteUrl) : null;
	if (branch) {
		args.push(
			'--preview-name',
			branch,
			'--cmd-url-env-var-name',
			'CONVEX_URL',
			'--cmd',
			GUARD_COMMAND
		);
	}
	const token = execution.env.CONVEX_MANAGEMENT_TOKEN;
	const projectId = execution.env.CONVEX_PROJECT_ID;
	const management = recovery.management ?? previewManagement;
	const env = {
		...convexDeployEnvironment(platform, execution.env),
		...(generation && { [GENERATION_ENV]: generation.value })
	};

	for (let executions = 1; ; executions++) {
		if (branch && generation) {
			await preparePreviewClaim(branch, generation, executions, execution, management);
		}
		console.log('Deploying Convex functions...');
		const result = await execution.run({
			command: 'bun',
			args: ['x', ...args],
			output: 'capture',
			env
		});
		throwIfStopped(result);
		const output = stripAnsi(result.stdout + '\n' + result.stderr);
		for (const line of output.split('\n'))
			if (line.startsWith('preview-guard: ')) console.log(line);
		if (result.ok) {
			const deployment = branch ? pushedTarget(output) : firstTarget(output);
			if (deployment.name) {
				console.log(`Detected Convex deployment: ${deployment.name}`);
				if (deployment.urlSlug !== deployment.name)
					console.log(`  Regional URL: ${deployment.urlSlug}.convex.cloud`);
			} else {
				console.warn(
					`${colors.yellow}Warning: Could not parse deployment URL from convex deploy output${colors.reset}`
				);
			}
			return generation ? { ...deployment, generation } : deployment;
		}
		const remains =
			executions < MAX_DEPLOY_EXECUTIONS &&
			result.kind === 'non_zero_exit' &&
			result.exitCode !== undefined &&
			result.signal === undefined;
		if (
			remains &&
			branch &&
			(GUARD_REFUSAL.test(output) || DELETED_TARGET.test(output) || PUSH_COLLISION.test(output))
		) {
			console.log(`Deploy attempt ${executions} ended; observing the preview again.`);
			continue;
		}
		if (
			remains &&
			platform.isPreview &&
			token &&
			projectId &&
			/DeploymentQuotaReached/.test(output)
		) {
			if (branch && generation) await requireBranchHead(branch, generation, execution);
			await prunePreviewForQuota(
				platform,
				execution,
				recovery,
				management,
				{ token, projectId },
				executions
			);
			continue;
		}
		// A preview pushes to an empty or seeded preview database, so its output holds
		// no production data. Production schema errors can print stored documents.
		requireCommand(result, 'Convex deployment failed.', { showOutput: platform.isPreview });
	}
}

/**
 * Fails a preview build whose Convex preview another build replaced or marked
 * in the meantime, so its frontend never ships against a backend of another
 * generation.
 */
export async function confirmPreviewOwnership(
	deployment: ConvexDeployment,
	platform: PlatformContext,
	execution = createDeploymentExecution()
): Promise<void> {
	const generation = deployment.generation;
	if (!platform.isPreview || !platform.gitRef || !generation) return;
	const name = deployment.name;
	if (!name) throw new DeploymentError('configuration', 'The preview deployment has no name.');
	for (let attempt = 1; ; attempt++) {
		let read: MarkerRead;
		try {
			read = await readMarker(name, execution);
		} catch (error) {
			if (
				attempt < FINAL_CHECK_TRIES &&
				error instanceof DeploymentError &&
				error.code === 'command_failed'
			)
				continue;
			throw error;
		}
		if (read.kind === 'marked' && read.generation.value === generation.value) return;
		throw new DeploymentError(
			'superseded',
			read.kind === 'deleted'
				? `Another build deleted Convex preview ${name}; this build's frontend would use the deleted one.`
				: `Convex preview ${name} no longer carries this build's generation; this build leaves it to the build that marked it.`
		);
	}
}

/** Set SITE_URL, verify it, validate required values, then seed the preview admin. */
export async function setupPreviewEnv(
	deployment: ConvexDeployment,
	platform: PlatformContext,
	execution = createDeploymentExecution()
): Promise<void> {
	checkAborted(execution.signal);
	if (!deployment.name)
		throw new DeploymentError(
			'configuration',
			'Could not detect Convex deployment name. Cannot set SITE_URL.'
		);
	if (!platform.siteUrl)
		throw new DeploymentError(
			'configuration',
			'Site URL is not available. Cannot set SITE_URL for preview.'
		);
	const previewSiteUrl = platform.siteUrl;
	requireCommand(
		await execution.run({
			command: 'bunx',
			args: [
				'convex',
				'env',
				'set',
				'--deployment-name',
				deployment.name,
				'CAPABILITY_PROFILE',
				'preview'
			]
		}),
		'Failed to set the preview capability profile.'
	);
	console.log(`Setting SITE_URL for preview: ${previewSiteUrl}`);
	const { result: setResult } = await execution.retry(
		{
			command: 'bunx',
			args: [
				'convex',
				'env',
				'set',
				'--deployment-name',
				deployment.name,
				'SITE_URL',
				previewSiteUrl
			]
		},
		{
			maxAttempts: 5,
			delay: { kind: 'fixed', delayMs: 5000 },
			shouldRetry: () => true,
			onFailedAttempt: ({ attempt, maxAttempts, willRetry }) => {
				if (willRetry)
					console.log(
						`[Attempt ${attempt}/${maxAttempts}] convex env set SITE_URL failed; retrying in 5s...`
					);
			}
		}
	);
	requireCommand(setResult, 'Failed to set SITE_URL for preview after all attempts.');
	console.log(`${colors.green}SITE_URL set successfully${colors.reset}`);
	console.log('Verifying SITE_URL was set correctly...');
	const listResult = await execution.run({
		command: 'bunx',
		args: ['convex', 'env', 'list', '--deployment-name', deployment.name],
		output: 'capture'
	});
	throwIfStopped(listResult);
	if (listResult.ok) {
		const actualSiteUrl = listResult.stdout.match(/^SITE_URL=(.+)$/m)?.[1];
		if (actualSiteUrl) {
			if (actualSiteUrl !== previewSiteUrl)
				throw new DeploymentError('configuration', 'SITE_URL mismatch in preview environment.');
			console.log(`${colors.green}SITE_URL verified: ${previewSiteUrl}${colors.reset}`);
		} else {
			console.warn(
				`${colors.yellow}Warning: Could not find SITE_URL in env list output${colors.reset}`
			);
		}
	} else {
		console.warn(
			`${colors.yellow}Warning: Could not verify SITE_URL (env list failed)${colors.reset}`
		);
	}
	await validateConvexEnv(platform, deployment, execution);
	// Runtime preview defaults remain the sole source of the admin password.
	console.log('Seeding preview admin user...');
	const seedResult = await execution.run({
		command: 'bunx',
		args: ['convex', 'run', '--deployment-name', deployment.name, 'previewDev:ensurePreviewAdmin']
	});
	throwIfStopped(seedResult);
	if (seedResult.ok) {
		console.log(`${colors.green}=== Preview Admin Seeded ===${colors.reset}`);
		console.log('  Email:    admin@preview.dev');
		console.log('  Password: (PREVIEW_ADMIN_PASSWORD)');
	} else {
		console.warn(
			`${colors.yellow}Warning: Preview admin seeding failed (non-blocking). Set PREVIEW_ADMIN_PASSWORD as a Convex preview default env var (bunx convex env default set --type preview).${colors.reset}`
		);
	}
}

/**
 * Write E2E config for preview deployments. The source SHA and Workers build
 * UUID let CI reject a stale alias, including a rebuild of the same commit.
 */
export function writeE2eConfig(
	platform: PlatformContext,
	buildEnv: Record<string, string | undefined>
): void {
	const configDir = 'static/.well-known';
	const configPath = `${configDir}/e2e-config.json`;
	if (!platform.isPreview || !buildEnv.PUBLIC_CONVEX_URL) {
		fs.rmSync(configPath, { force: true });
		return;
	}
	const e2eConfig = {
		convexUrl: buildEnv.PUBLIC_CONVEX_URL,
		convexSiteUrl: buildEnv.PUBLIC_CONVEX_SITE_URL,
		sourceSha:
			buildEnv.WORKERS_CI_COMMIT_SHA ||
			buildEnv.VERCEL_GIT_COMMIT_SHA ||
			buildEnv.APP_BUILD_SHA ||
			undefined,
		buildUuid: buildEnv.WORKERS_CI_BUILD_UUID || undefined,
		generatedAt: new Date().toISOString()
	};
	if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });
	fs.writeFileSync(configPath, JSON.stringify(e2eConfig, null, 2));
	console.log(`${colors.green}E2E config written to ${configPath}${colors.reset}`);
}

/** Resolve the canonical origin before deployment mutates any remote service. */
export function resolveDeploymentSiteOrigin(
	platform: PlatformContext,
	env: NodeJS.ProcessEnv = process.env
): string {
	if (platform.isPreview) {
		if (!platform.siteUrl) {
			throw new DeploymentError(
				'configuration',
				'Preview builds require a platform preview URL for canonical metadata.'
			);
		}
		return normalizeSiteOrigin(platform.siteUrl);
	}

	const publicSiteUrl = env.PUBLIC_SITE_URL ? normalizeSiteOrigin(env.PUBLIC_SITE_URL) : undefined;
	const siteUrl = env.SITE_URL ? normalizeSiteOrigin(env.SITE_URL) : undefined;
	if (publicSiteUrl && siteUrl && publicSiteUrl !== siteUrl) {
		throw new DeploymentError(
			'configuration',
			`PUBLIC_SITE_URL (${publicSiteUrl}) conflicts with SITE_URL (${siteUrl}).`
		);
	}
	const origin =
		publicSiteUrl ??
		siteUrl ??
		(platform.siteUrl ? normalizeSiteOrigin(platform.siteUrl) : undefined);
	if (!origin) {
		throw new DeploymentError(
			'configuration',
			'Production builds require PUBLIC_SITE_URL, SITE_URL, or a platform URL.'
		);
	}
	return origin;
}

/** Compute build environment without changing the invocation's runtime environment. */
export function computeBuildEnv(
	platform: PlatformContext,
	deployment: ConvexDeployment,
	env: NodeJS.ProcessEnv = process.env,
	siteOrigin = resolveDeploymentSiteOrigin(platform, env)
): Record<string, string | undefined> {
	const buildEnv: Record<string, string | undefined> = { ...env };
	delete buildEnv.__VARLOCK_ENV;
	let deploymentUrlSlug = deployment.urlSlug;
	if (!deploymentUrlSlug) {
		const convexDeployKey = env.CONVEX_DEPLOY_KEY;
		if (convexDeployKey) {
			const parts = convexDeployKey.split('|');
			if (parts.length >= 2) {
				const keyParts = (parts[0] ?? '').split(':');
				const name = keyParts[keyParts.length - 1] ?? null;
				deploymentUrlSlug = name;
			}
		}
	}
	if (deploymentUrlSlug) {
		buildEnv.PUBLIC_CONVEX_URL = `https://${deploymentUrlSlug}.convex.cloud`;
		buildEnv.PUBLIC_CONVEX_SITE_URL = `https://${deploymentUrlSlug}.convex.site`;
		console.log(`PUBLIC_CONVEX_URL: ${buildEnv.PUBLIC_CONVEX_URL}`);
		console.log(`PUBLIC_CONVEX_SITE_URL: ${buildEnv.PUBLIC_CONVEX_SITE_URL}`);
	} else {
		console.warn(
			`${colors.yellow}Warning: Could not determine Convex deployment URL${colors.reset}`
		);
	}
	if (platform.isPreview) {
		// Hosting dashboards often share build variables across triggers, so a
		// preview would otherwise bundle the production PostHog project key.
		// Blank, not delete: execution overlays this map on the inherited env.
		buildEnv.PUBLIC_POSTHOG_API_KEY = '';
		buildEnv.PUBLIC_POSTHOG_HOST = '';
		buildEnv.PUBLIC_POSTHOG_ALLOWED_HOSTS = '';
		buildEnv.SITE_URL = siteOrigin;
		buildEnv.PUBLIC_SITE_URL = siteOrigin;
		console.log(`SITE_URL (for SvelteKit build): ${siteOrigin}`);
		console.log(`PUBLIC_SITE_URL (for SvelteKit build): ${siteOrigin}`);
	} else {
		buildEnv.PUBLIC_SITE_URL = siteOrigin;
		console.log(`PUBLIC_SITE_URL (for SvelteKit build): ${siteOrigin}`);
	}
	return buildEnv;
}

export async function buildSvelteKit(
	buildEnv: Record<string, string | undefined>,
	execution = createDeploymentExecution()
): Promise<void> {
	console.log('Building SvelteKit...');
	requireCommand(
		await execution.run({
			command: 'bun',
			args: ['run', 'build'],
			env: { ...buildEnv, __VARLOCK_ENV: undefined },
			output: 'inherit'
		}),
		'SvelteKit build failed.'
	);
}
