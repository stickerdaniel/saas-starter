import { validateConvexEnvironment } from '../validate-convex-env';
import {
	checkAborted,
	createDeploymentExecution,
	DeploymentError,
	throwIfStopped
} from './execution';
import { convexCli, onTarget, type ConvexTarget } from './target';
import { colors } from './utils';

export type ReleaseProfile = 'production' | 'preview';

/** Validate in-process: no nested CLI/runner process group or second logging boundary. */
export async function validateConvexEnv(
	target: ConvexTarget,
	profile: ReleaseProfile,
	execution = createDeploymentExecution()
): Promise<void> {
	checkAborted(execution.signal);
	console.log(`Checking required Convex environment variables (${profile})...`);
	await validateConvexEnvironment(
		[...convexCli(target).selector],
		profile,
		onTarget(execution, target)
	);
}

/** Verify SITE_URL, validate required values, then seed the preview admin. */
export async function checkPreviewEnv(
	target: ConvexTarget,
	previewSiteUrl: string,
	execution = createDeploymentExecution()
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
	const seedResult = await run.run({
		command: 'bunx',
		args: ['convex', 'run', ...selector, 'previewDev:ensurePreviewAdmin']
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
