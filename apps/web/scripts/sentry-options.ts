import type { sentrySvelteKit } from '@sentry/sveltekit/vite';
import { isDeployStackBuild } from './build-target.ts';

type SentrySvelteKitOptions = NonNullable<Parameters<typeof sentrySvelteKit>[0]>;

const CLIENT_OUTPUT_ASSETS = '.svelte-kit/output/client/**/*.{js,mjs,cjs}';

export function sentrySvelteKitOptions(env: Partial<Record<string, string>>, release: string) {
	return {
		autoUploadSourceMaps: !!(env.SENTRY_AUTH_TOKEN && env.SENTRY_ORG && env.SENTRY_PROJECT),
		release: { name: release },
		telemetry: false,
		...(isDeployStackBuild(env) && { sourcemaps: { assets: CLIENT_OUTPUT_ASSETS } })
	} satisfies SentrySvelteKitOptions;
}
