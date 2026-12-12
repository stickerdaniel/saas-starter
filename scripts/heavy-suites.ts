import { heavySuiteSequencer } from '../apps/web/scripts/vitest-sequencer.ts';

export const HEAVY_TOOLING_SUITES = [
	'eslint/config-coverage.test.ts',
	'scripts/static-checks.format-scope.test.ts',
	'scripts/static-checks.format-paths.test.ts',
	'scripts/static-checks.format-project.test.ts',
	'scripts/static-checks.compat-contract.test.ts',
	'scripts/static-checks.knip.test.ts',
	'scripts/static-checks.compat.test.ts',
	'scripts/static-checks.knip-cli.test.ts',
	'scripts/static-checks.format.test.ts',
	'scripts/static-checks.processes.test.ts',
	'scripts/static-checks.knip-types.test.ts',
	'scripts/template-setup.integration.test.ts',
	'scripts/static-checks.test.ts',
	'scripts/convex-consumer-compat.baseline.test.ts',
	'scripts/convex-consumer-compat.workspace-head.test.ts',
	'scripts/convex-consumer-compat.launcher.test.ts',
	'scripts/convex-consumer-compat.test.ts'
];

export const HeavySuiteSequencer = heavySuiteSequencer(HEAVY_TOOLING_SUITES);
