import { defineApp } from 'convex/server';
import { v } from 'convex/values';
import betterAuth from '../convex-components/betterAuth/convex.config';
import resend from '@convex-dev/resend/convex.config';
import autumn from '@useautumn/convex/convex.config';
import agent from '@convex-dev/agent/convex.config';
import rateLimiter from '@convex-dev/rate-limiter/convex.config';
import convexFilesControl from '@gilhrpenner/convex-files-control/convex.config';
import { validateCapabilityEnvironment, type CapabilityEnvironment } from '../shared/dev/features';
import type { CoercedEnvSchema } from '../confect/convex-env';

validateCapabilityEnvironment(process.env);

type BootstrapEnv = 'BETTER_AUTH_SECRET' | 'SITE_URL';
type PolicyOptionality<K> = K extends BootstrapEnv ? 'required' : 'optional';
type SchemaOptionality<K> = K extends keyof CoercedEnvSchema
	? undefined extends CoercedEnvSchema[K]
		? 'optional'
		: 'required'
	: 'undeclared';
type EnvDeclaration = {
	[K in keyof CoercedEnvSchema | keyof CapabilityEnvironment | BootstrapEnv]-?: {
		isOptional: SchemaOptionality<K> extends PolicyOptionality<K>
			? PolicyOptionality<K>
			: `Mark ${K} @${PolicyOptionality<K>} in .env-convex.schema`;
	};
};

/**
 * Declared Convex backend environment variables.
 *
 * Convex validates these at push time (missing required vars or values that
 * fail their validator reject the deploy) and emits a typed `env` object into
 * `_generated/server`. This mirrors `.env-convex.schema`, which stays the
 * canonical superset for code generation and for the scripts that read
 * variable names and requiredness. Its `@type=*` decorators do not coerce or
 * validate anything here, and it drives no redaction: no value on this path is
 * loaded by varlock.
 *
 * Env values are always strings, so only string-like validators are allowed
 * (`v.string()`, string `v.literal()`/`v.union()`, and `v.optional()`).
 */
const app = defineApp({
	env: {
		// Required, string-like (deploy-time presence + value guard)
		BETTER_AUTH_SECRET: v.string(),
		SITE_URL: v.string(), // @type=url in the schema documents intent only
		// Provider groups are structurally validated above against CAPABILITY_PROFILE.
		RESEND_API_KEY: v.optional(v.string()),
		AUTH_EMAIL: v.optional(v.string()),
		EMAIL_ASSET_URL: v.optional(v.string()), // @type=url in the schema documents intent only
		AUTUMN_SECRET_KEY: v.optional(v.string()),
		OPENROUTER_API_KEY: v.optional(v.string()),
		// Optional
		CAPABILITY_PROFILE: v.optional(
			v.union(v.literal('local'), v.literal('test'), v.literal('preview'), v.literal('production'))
		),
		BETTER_AUTH_SECRETS: v.optional(v.string()),
		RESEND_WEBHOOK_SECRET: v.optional(v.string()),
		AUTH_GOOGLE_ID: v.optional(v.string()),
		AUTH_GOOGLE_SECRET: v.optional(v.string()),
		AUTH_GITHUB_ID: v.optional(v.string()),
		AUTH_GITHUB_SECRET: v.optional(v.string()),
		AUTH_E2E_TEST_SECRET: v.optional(v.string()),
		PREVIEW_ADMIN_PASSWORD: v.optional(v.string()),
		ADMIN_TIME_ZONE: v.optional(v.string()), // IANA name, checked at use (resolveTimeZone)
		AUTUMN_WEBHOOK_SECRET: v.optional(v.string()), // unset pauses admin customer emails and the founder cancellation email
		MCP_PUBLIC_ORIGIN: v.optional(v.string()),
		// @type=boolean cannot be expressed here either, and nothing coerces it:
		// runtime code compares the raw 'true' string.
		LOCAL_CONVEX_DEV: v.optional(v.string()),
		LOCAL_SEEDED_ADMIN_EMAIL: v.optional(v.string()),
		LOCAL_SEEDED_ADMIN_PASSWORD: v.optional(v.string()),
		LOCAL_SEEDED_ADMIN_NAME: v.optional(v.string())
	} satisfies EnvDeclaration
});
app.use(betterAuth);
app.use(resend);
app.use(autumn);
app.use(agent);
app.use(rateLimiter);
app.use(convexFilesControl);
/**
 * Convex application configured with Autumn billing, Resend email, and AI Agent.
 *
 * This configuration registers plugins with the Convex backend:
 * - Autumn: Subscription and usage tracking functionality
 * - Resend: Transactional email delivery
 * - Agent: AI-powered conversation and thread management
 */
export default app;
