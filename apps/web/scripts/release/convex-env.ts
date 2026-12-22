import { validateConvexEnvironment } from '../validate-convex-env';
import { convexRunFailure, runIdempotentFunction } from './convex-run';
import {
	checkAborted,
	commandError,
	createDeploymentExecution,
	DeploymentError,
	throwIfStopped
} from './execution';
import { convexCli, onTarget, type ConvexTarget } from './target';
import { colors } from './utils';

export type ReleaseProfile = 'production' | 'preview';

/** Validate in-process: no nested CLI/runner process group or second logging boundary. */
export type ManagedConvexEnv = {
	readonly SITE_URL: string;
	readonly CAPABILITY_PROFILE: ReleaseProfile;
};

export async function validateConvexEnv(
	target: ConvexTarget,
	profile: ReleaseProfile,
	execution = createDeploymentExecution(),
	managed?: ManagedConvexEnv
): Promise<Record<string, string> | null> {
	checkAborted(execution.signal);
	console.log(`Checking required Convex environment variables (${profile})...`);
	const validated = await validateConvexEnvironment(
		[...convexCli(target).selector],
		profile,
		onTarget(execution, target),
		managed
	);
	if (validated === null && (managed || isKeyed(target)))
		throw new DeploymentError(
			'configuration',
			`The deploy key cannot list the Convex environment, so the required ${profile} values stay unverified.`
		);
	return validated;
}

const isKeyed = (target: ConvexTarget): boolean =>
	target.kind === 'hosted' && target.deployment.kind === 'keyed';

export async function checkManagedEnv(
	target: ConvexTarget,
	managed: ManagedConvexEnv,
	execution = createDeploymentExecution()
): Promise<void> {
	const stored = await validateConvexEnv(target, managed.CAPABILITY_PROFILE, execution);
	if (!stored)
		throw new DeploymentError(
			'configuration',
			'The deploy key cannot list the Convex environment, so the managed values stay unverified.'
		);
	if (stored.SITE_URL !== managed.SITE_URL)
		throw new DeploymentError(
			'configuration',
			`SITE_URL mismatch in the ${managed.CAPABILITY_PROFILE} environment.`
		);
}

/** Verify SITE_URL, validate required values, then seed the preview admin. */
export async function checkPreviewEnv(
	target: ConvexTarget,
	previewSiteUrl: string,
	execution = createDeploymentExecution(),
	requireSeed = false
): Promise<void> {
	checkAborted(execution.signal);
	const { selector } = convexCli(target);
	const run = onTarget(execution, target);
	console.log('Verifying SITE_URL was set correctly...');
	const listResult = await run.run({
		command: 'bunx',
		args: ['convex', 'env', 'list', '--include-values', ...selector],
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
	await validateConvexEnv(target, 'preview', execution);
	// Runtime preview defaults remain the sole source of the admin password.
	console.log('Seeding preview admin user...');
	const seedResult = await runIdempotentFunction(run, 'Preview admin seeding', {
		command: 'bunx',
		args: ['convex', 'run', ...selector, 'previewDev:ensurePreviewAdmin']
	});
	throwIfStopped(seedResult);
	if (seedResult.ok) {
		console.log(`${colors.green}=== Preview Admin Seeded ===${colors.reset}`);
		console.log('  Email:    admin@preview.dev');
		console.log('  Password: (PREVIEW_ADMIN_PASSWORD)');
	} else if (requireSeed) {
		throw commandError(
			'Preview admin seeding failed. Check that PREVIEW_ADMIN_PASSWORD in the environment of the deploy is set and has at most 256 characters.\n' +
				convexRunFailure(seedResult).reason,
			seedResult
		);
	} else {
		console.warn(
			`${colors.yellow}Warning: Preview admin seeding failed (non-blocking). ${convexRunFailure(seedResult).reason} Set PREVIEW_ADMIN_PASSWORD as a Convex preview default env var (bunx convex env default set --type preview).${colors.reset}`
		);
	}
}
