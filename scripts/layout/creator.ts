import { CHECKER_HARNESS_EDITS, CREATOR_GUARD_TEST_EDITS } from './checker-harness.ts';
import type { Edit, Replacement } from './replacements.ts';

const CREATOR_SEED_EDITS: readonly Edit[] = [
	['(seed.rootScripts ?? ROOT_CREATOR_SCRIPTS)', '(seed.rootScripts ?? [])'],
	[
		`seed.childManifest ?? '{"name":"create-saas-starter","scripts":{"knip":"knip"}}\\n'`,
		`seed.childManifest ??\n\t\t\t\t\t'{"name":"create-saas-starter","scripts":{"typecheck":"tsc --noEmit","test":"vitest run","build":"bun scripts/build.ts","test:packed":"bun scripts/test-packed.ts","knip":"knip"}}\\n'`
	]
];

export const CREATOR_REPLACEMENTS: readonly Replacement[] = [
	{
		from: 'scripts/static-checks.knip-types.test.ts',
		sha256: '3941f233295973a79fc5a75dd10115df672ae31750f8f9ed1ba91428d93966c3',
		content: CREATOR_GUARD_TEST_EDITS
	},
	{
		from: 'scripts/__fixtures__/static-checks/knip-harness.ts',
		sha256: '16dc59b5eb46ef3d3ec594d59fa175fb6249c60e1aa89fa32c5c96a684ba299a',
		content: [...CREATOR_SEED_EDITS, ...CHECKER_HARNESS_EDITS]
	}
];
