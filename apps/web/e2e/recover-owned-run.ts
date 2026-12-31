/**
 * Deletes what a killed run left on a deployed backend, then the run's ledger.
 *
 * Usage, in apps/web with the AUTH_E2E_TEST_SECRET of that backend in the shell or .env.test:
 *   VARLOCK_ENV=test bun e2e/recover-owned-run.ts <run> <PUBLIC_CONVEX_URL of that run>
 */
import 'varlock/auto-load';
import { deleteOwnedRun } from './global-teardown';

const [runId, url] = process.argv.slice(2);
if (!runId || !url) throw new Error('Usage: bun e2e/recover-owned-run.ts <run> <Convex URL>');
await deleteOwnedRun(runId, url);
