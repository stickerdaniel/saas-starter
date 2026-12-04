import { runStaticChecks } from '../../static-checks';
import { WORKSPACE_CHECK_LAYOUT } from '../../workspace-check-layout';

process.exitCode = 2;
await runStaticChecks(WORKSPACE_CHECK_LAYOUT);
