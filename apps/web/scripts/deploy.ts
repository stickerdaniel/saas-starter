/**
 * Platform-aware deployment script
 *
 * Supports Vercel, Cloudflare Workers/Pages, and unknown platforms.
 * Platform is auto-detected from environment variables.
 *
 * Handles:
 * - Platform detection (Vercel, Cloudflare Workers/Pages, unknown)
 * - Tolgee translation tagging and pulling (optional, skipped without TOLGEE_API_KEY)
 * - Convex environment variable validation (production and preview)
 * - Authored-content generation and Confect codegen, checked against the CLI write sets
 * - Convex deployment
 * - Preview environment setup (SITE_URL, admin seeding)
 * - E2E config file generation (preview only)
 * - SvelteKit build
 */

import { reportCliFailure, withCliSignals } from './release/cli';
import { checkAborted, createDeploymentExecution } from './release/execution';
import { afterPush } from './release/after-push';
import { resolveDeploymentSiteOrigin } from './release/origin';
import { prepare, type PrepareOptions } from './release/prepare';
import { deployedTarget, hostedTarget } from './release/target';
import { syncTranslations } from './release/translations';
import { colors } from './release/utils';
import { detectPlatform } from './deploy/platform';
import {
	buildSvelteKit,
	computeBuildEnv,
	confirmPreviewOwnership,
	deployConvex,
	setPreviewEnv,
	setProductionCapabilityProfile,
	writeE2eConfig,
	type PreviewRecovery
} from './deploy/steps';

export async function main(
	execution = createDeploymentExecution(),
	options: {
		recovery?: PreviewRecovery;
		writeConfig?: typeof writeE2eConfig;
	} & Pick<PrepareOptions, 'confectPreflight' | 'generatedInputs'> = {}
): Promise<void> {
	checkAborted(execution.signal);
	const platform = detectPlatform(execution.env);
	console.log(`Platform: ${platform.platform}`);
	console.log(`Environment: ${platform.environment}`);
	const siteOrigin = resolveDeploymentSiteOrigin(platform, execution.env);
	await syncTranslations(platform, execution);
	if (!platform.isPreview) await setProductionCapabilityProfile(platform, execution);
	if (platform.environment === 'development')
		console.log(
			`${colors.yellow}Unknown environment: ${platform.environment}, skipping env var check${colors.reset}`
		);
	await prepare(execution, {
		production:
			platform.environment === 'production'
				? hostedTarget(execution.env, { kind: 'production' })
				: null,
		confectPreflight: options.confectPreflight,
		generatedInputs: options.generatedInputs
	});
	const deployment = await deployConvex(platform, execution, options.recovery);
	const previewSiteUrl = platform.isPreview
		? await setPreviewEnv(deployment, platform, execution)
		: null;
	await afterPush(execution, {
		target: deployedTarget(execution.env, deployment.name),
		previewSiteUrl
	});
	const buildEnv = computeBuildEnv(platform, deployment, execution.env, siteOrigin);
	(options.writeConfig ?? writeE2eConfig)(platform, buildEnv);
	await buildSvelteKit(buildEnv, execution);
	await confirmPreviewOwnership(deployment, platform, execution);
	checkAborted(execution.signal);
	console.log(`${colors.green}Deployment complete!${colors.reset}`);
}

/** This CLI boundary alone owns failure reporting and its process exit code. */
export async function runDeploymentCli(
	execution = createDeploymentExecution(),
	options: Parameters<typeof main>[1] = {}
): Promise<void> {
	try {
		await main(execution, options);
	} catch (error) {
		reportCliFailure(error);
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await withCliSignals((signal) => runDeploymentCli(createDeploymentExecution({ signal })));
}
