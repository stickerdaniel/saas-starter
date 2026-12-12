import { sanitizedGitEnv } from '../../../packages/tooling/src/git-context';
import { workspaceCheckout, type CheckoutFiles } from './compat-harness';

export function compatibilityFixtureEnv(): NodeJS.ProcessEnv {
	const env = sanitizedGitEnv();
	delete env.CI;
	delete env.CONVEX_COMPAT_BASE;
	return env;
}

export const users = (viewer: string | null) => {
	const builders = [...new Set(['queryGeneric', ...(viewer ? [viewer] : [])])].sort();
	return [
		`import { ${builders.join(', ')} } from 'convex/server';`,
		'',
		...(viewer ? [`export const viewer = ${viewer}({ handler: async () => null });`] : []),
		'export const settings = queryGeneric({ handler: async () => null });',
		''
	].join('\n');
};

export const jobs = (
	finish: boolean
) => `import { ${finish ? 'internalMutationGeneric, ' : ''}mutationGeneric } from 'convex/server';
import { internal } from './_generated/api';

export const start = mutationGeneric({
	handler: async (ctx) => {
		await ctx.scheduler.runAfter(0, internal.jobs.finish, {});
		return null;
	}
});
${finish ? '\nexport const finish = internalMutationGeneric({ handler: async () => null });\n' : ''}`;

const AUTUMN = `import { actionGeneric } from 'convex/server';

export const check = actionGeneric({ handler: async () => null });
`;

export const APP: CheckoutFiles = {
	'src/lib/convex/users.ts': users('queryGeneric'),
	'src/lib/convex/jobs.ts': jobs(true),
	'src/lib/convex/autumn.ts': AUTUMN,
	'src/routes/+page.ts': `import { api } from '#lib/convex/_generated/api.js';

export const load = () => ({ viewer: api.users.viewer, billing: (api as any).autumn });
`,
	'src/routes/account/+page.svelte': `<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '#lib/convex/_generated/api.js';

	const settings = useQuery(api.users.settings, {});
</script>
`
};

export const unresolvedSchedule = [
	'export const schedule = Effect.gen(function* () {',
	'	const scheduler = yield* Scheduler;',
	'	yield* scheduler.runAfter(Duration.zero, pickNew(), {});',
	'});',
	''
].join('\n');

export type ConvexConfig = Record<string, unknown>;

export const OWNER = 'packages/backend/convex.json';
export const LAUNCHER = 'apps/web/convex.json';
export const LAUNCHED_FUNCTIONS = '../../packages/backend/convex/';
export const TWO_CONFIGS = `the working tree holds ${LAUNCHER} and ${OWNER}, so this check cannot tell which one is its backend.`;

export function launcherCheckout(
	files: CheckoutFiles,
	owner: (config: ConvexConfig) => ConvexConfig = (config) => config,
	launcher: (owner: ConvexConfig) => ConvexConfig = (config) => ({
		...config,
		functions: LAUNCHED_FUNCTIONS
	})
): CheckoutFiles {
	const checkout = workspaceCheckout(files);
	const config = owner(JSON.parse(checkout[OWNER]!) as ConvexConfig);
	return {
		...checkout,
		[OWNER]: JSON.stringify(config),
		[LAUNCHER]: JSON.stringify(launcher(config))
	};
}
