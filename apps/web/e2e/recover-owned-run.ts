/**
 * Deletes what a killed run left on a deployed backend, then the run's ledger. Refuses while
 * the run is still going.
 *
 * Usage, in apps/web with the AUTH_E2E_TEST_SECRET of that backend in the shell or .env.test:
 *   VARLOCK_ENV=test bun e2e/recover-owned-run.ts e2e/.auth/owned/<run> <PUBLIC_CONVEX_URL of that run>
 */
import 'varlock/auto-load';
import { resolve } from 'node:path';
import { deleteOwnedRun } from './global-teardown';
import { assertRunEnded } from './utils/owned-test-data';

const [directory, url] = process.argv.slice(2);
if (!directory || !url)
	throw new Error('Usage: bun e2e/recover-owned-run.ts e2e/.auth/owned/<run> <Convex URL>');
const ledger = resolve(directory);
assertRunEnded(ledger);
await deleteOwnedRun(ledger, url);
