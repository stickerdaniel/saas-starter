/**
 * Typed Convex Environment Variable Access
 *
 * Declared in: ./convex.config.ts (`defineApp` `env` block). Convex validates
 * presence and validators at push time and emits the typed `env` object below.
 * `env` is a plain alias of `process.env` (see `_generated/server`), so the
 * required/optional split comes for free: required vars type as `string`,
 * optional vars as `string | undefined`.
 *
 * varlock (.env-convex.schema) stays canonical for code generation and for the
 * scripts that check which vars exist and which are required; the `satisfies`
 * on the env block in `src/lib/convex/convex.config.ts` keeps the two
 * declarations in sync.
 *
 * What it does NOT do, despite what the decorators suggest: no value ever
 * passes through varlock on this path. `.env.convex.local` is read by a
 * hand-written parser in vite.config.ts and deployed values live in the Convex
 * deployment, so `@type=url` and `@type=boolean` are documentation here, not
 * validation. Redaction is likewise not driven from this schema — varlock only
 * redacts values it loaded itself.
 */

import {
	resolveProfileCapabilityConfigurations,
	type AiConfiguration,
	type BillingConfiguration,
	type CapabilityConfiguration,
	type CapabilityConfigurations,
	type EmailConfiguration
} from '../shared/dev/features';
import { env } from '../convex/_generated/server';

// Required keys type as `string`; optional keys as `string | undefined`.
type RequiredKeys = {
	[K in keyof typeof env]-?: undefined extends (typeof env)[K] ? never : K;
}[keyof typeof env];

/**
 * Placeholders for vars accessed at module-analysis time.
 *
 * Convex bundles and statically analyzes modules before env vars are available,
 * and `env` is just `process.env`, so a top-level read returns `undefined`
 * during that pass. `createApi()` in adapter.ts calls `createAuthOptions()` at
 * load time to extract the Better Auth schema, so these vars must return
 * something during analysis. Placeholders are never used at runtime -- the
 * declared `env` block makes Convex reject a deploy that is missing the real
 * values.
 */
const ANALYSIS_PLACEHOLDERS: Partial<Record<string, string>> = {
	BETTER_AUTH_SECRET: 'placeholder-secret-for-analysis',
	SITE_URL: 'https://placeholder.invalid'
};

export type RequireEnvOptions = {
	/** Human-readable feature name this env var gates (e.g., "billing & checkout"). */
	feature?: string;
	/** Reference doc or example file path. Defaults to `.env.convex.example`. */
	docs?: string;
};

/**
 * Get a required env var or throw with a helpful message.
 * Only accepts keys marked `@required` in `.env-convex.schema`.
 *
 * Falls back to analysis placeholders for vars that are read at module load
 * time (before Convex sets env vars). All other missing vars throw immediately.
 *
 * Pass `opts.feature` to make the error message name the gated feature, which
 * surfaces a useful breadcrumb in Convex logs when an end-user flow trips it.
 */
export function requireEnv<K extends RequiredKeys>(name: K, opts?: RequireEnvOptions): string {
	const value = env[name];
	if (value) return value;

	const placeholder = ANALYSIS_PLACEHOLDERS[name as string];
	if (placeholder) return placeholder;

	const feature = opts?.feature ? ` (needed for: ${opts.feature})` : '';
	const docs = opts?.docs ?? '.env.convex.example';

	throw new Error(
		`[env] Missing ${name}${feature}\n` +
			`  Fix: bunx convex env set ${name} <value>\n` +
			`  See: ${docs}`
	);
}

export class CapabilityConfigurationError extends Error {
	constructor(
		readonly capability: keyof CapabilityConfigurations,
		readonly state: Exclude<CapabilityConfiguration<unknown>['state'], 'ready'>
	) {
		super(`[capability] ${capability} is ${state}`);
		this.name = 'CapabilityConfigurationError';
	}
}

/** Resolve provider configuration from the current Convex environment. */
export function getCapabilityConfigurations(): CapabilityConfigurations {
	return resolveProfileCapabilityConfigurations(env);
}

export function requireCapabilityConfiguration<Value>(
	capability: keyof CapabilityConfigurations,
	configuration: CapabilityConfiguration<Value>
): Value {
	if (configuration.state !== 'ready') {
		throw new CapabilityConfigurationError(capability, configuration.state);
	}
	return configuration.value;
}

export function requireBillingConfiguration(
	configuration = getCapabilityConfigurations().billing
): BillingConfiguration {
	return requireCapabilityConfiguration('billing', configuration);
}

export function requireEmailConfiguration(
	configuration = getCapabilityConfigurations().email
): EmailConfiguration {
	return requireCapabilityConfiguration('email', configuration);
}

export function requireAiConfiguration(
	configuration = getCapabilityConfigurations().ai
): AiConfiguration {
	return requireCapabilityConfiguration('ai', configuration);
}

// =============================================================================
// Optional OAuth providers - features gracefully disable if not set
// =============================================================================

/** Google OAuth - disabled if not configured */
export const googleOAuth = {
	enabled: !!(env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET),
	clientId: env.AUTH_GOOGLE_ID,
	clientSecret: env.AUTH_GOOGLE_SECRET
};

/** GitHub OAuth - disabled if not configured */
export const githubOAuth = {
	enabled: !!(env.AUTH_GITHUB_ID && env.AUTH_GITHUB_SECRET),
	clientId: env.AUTH_GITHUB_ID,
	clientSecret: env.AUTH_GITHUB_SECRET
};
