// Write-ahead ownership ledger for the backend data an E2E run creates.
//
// Global setup opens one run directory and passes its path to the workers through
// `E2E_OWNERSHIP_LEDGER`. Each worker process records
// what it is about to create in its own attempt file, `w<workerIndex>.json`,
// before the backend write. Playwright replaces a crashed worker under a new
// `workerIndex`, so the dead attempt's file stays next to its replacement's.
// Global teardown reads every attempt file of the run, deletes exactly what they
// list, and removes the directory only after a read-back finds nothing left.
//
// The directory of a run on the local test backend lies in the state folder of that
// backend, `.convex/<state>/owned/<runId>/`. It follows the branch the backend
// belongs to, and `RESET_LOCAL_BACKEND` deletes both together. The directory of a run
// on a deployed backend is `e2e/.auth/owned/<runId>/`.
//
// A killed run leaves its directory. `process.json` names the Playwright process of
// the run, so a run that is still going is told apart from a killed one. The next run
// on the same local backend deletes the data of a killed run first. A directory in
// `e2e/.auth/owned/` stops the next run, because it may list accounts of a deployed
// backend.
//
//   ownTestEmail(email, 'userEmails');          // before the sign-up request
//   ownAnonymousSupportOwner(anonymousUserId);  // before the first support thread
//   ownSupportThreads(created.threadIds);       // as soon as the IDs return
//   const fixtureToken = ownFixture({ kind: 'aiChatHistory' }); // before the seed

import { randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { basename, join, relative } from 'node:path';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isAnonymousUser } from '@repo/backend/confect/utils/anonymousUser.ts';
import {
	currentProcess,
	isAlive,
	readProcess,
	withCheckoutLock
} from '@repo/backend/scripts/checkout-lock.ts';
import {
	computeLocalConvexStateId,
	TEST_STATE_SUFFIX
} from '@repo/backend/scripts/local-convex-env.ts';

const LEDGER_ENV = 'E2E_OWNERSHIP_LEDGER';
const authDirectory = join(process.cwd(), 'e2e', '.auth');
const deployedRoot = join(authDirectory, 'owned');
// The single-file ledger of earlier checkouts; a leftover one lists data no run cleaned.
const legacyLedger = join(authDirectory, 'owned-test-data.json');

// Every test-only fixture carries its token, so recovery deletes rows by token
// and never by a user ID that a real account might hold.
const ownedFixture = Schema.Union([
	// Audit rows are found through the `by_admin` index of their fixture ID.
	Schema.Struct({
		kind: Schema.Literal('auditLog'),
		token: Schema.String,
		fixtureId: Schema.String
	}),
	Schema.Struct({ kind: Schema.Literal('aiChatHistory'), token: Schema.String }),
	Schema.Struct({ kind: Schema.Literal('supportNotification'), token: Schema.String })
]);
const ownedAttempt = Schema.Struct({
	runId: Schema.String,
	workerIndex: Schema.Int,
	userEmails: Schema.mutable(Schema.Array(Schema.String)),
	recipientEmails: Schema.mutable(Schema.Array(Schema.String)),
	/** Anonymous support IDs; teardown adds the user IDs of owned accounts. */
	supportOwners: Schema.mutable(Schema.Array(Schema.String)),
	/**
	 * Support threads by ID. A spec's own cleanup can delete the app rows that
	 * teardown finds threads through while the agent thread survives, so the IDs
	 * go here before that cleanup runs. Attempt files from before this field
	 * read as an empty list, so their accounts and owners stay recoverable.
	 */
	supportThreadIds: Schema.mutable(Schema.Array(Schema.String)).pipe(
		Schema.withDecodingDefault(Effect.succeed([]))
	),
	fixtures: Schema.mutable(Schema.Array(ownedFixture))
});
const decodeOwnedAttempt = Schema.decodeUnknownSync(ownedAttempt);

export type OwnedFixture = typeof ownedFixture.Type;
export type OwnedAttempt = typeof ownedAttempt.Type;
type WithoutToken<F> = F extends unknown ? Omit<F, 'token'> : never;
export type FixtureClaim = WithoutToken<OwnedFixture>;

/** The run directory that global setup opened, or undefined when no setup ran in this process tree. */
export function ownedLedger(): string | undefined {
	return process.env[LEDGER_ENV];
}

export function ownedRunId(): string | undefined {
	const ledger = ownedLedger();
	return ledger && basename(ledger);
}

const shown = (ledger: string) => relative(process.cwd(), ledger);
const processFile = (ledger: string) => join(ledger, 'process.json');
const backendUrlFile = (ledger: string) => join(ledger, 'backend-url');

// The state ID follows the checked-out branch, so only global setup computes it.
const localRoot = () =>
	join(
		process.cwd(),
		'.convex',
		computeLocalConvexStateId(process.cwd(), TEST_STATE_SUFFIX),
		'owned'
	);

function ledgersIn(root: string): string[] {
	return existsSync(root)
		? readdirSync(root, { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => join(root, entry.name))
		: [];
}

/** Throws while the run of this ledger is still going, because its tests use the listed data. */
export function assertRunEnded(ledger: string): void {
	const run = readProcess(processFile(ledger));
	if (run && isAlive(run))
		throw new Error(
			`Another E2E run is still going: process ${run.pid} uses the data listed in ${shown(ledger)}. ` +
				'Wait until it ends, or stop it with Ctrl+C.'
		);
}

function recoveryCommand(ledger: string): string {
	const file = backendUrlFile(ledger);
	const command = `VARLOCK_ENV=test bun e2e/recover-owned-run.ts ${shown(ledger)}`;
	if (existsSync(file)) return `${command} ${readFileSync(file, 'utf8')}`;
	return (
		`${command} <PUBLIC_CONVEX_URL of that run>\n` +
		`    An earlier version wrote this list and names no backend. If the run used the local test backend, ` +
		`delete ${shown(ledger)} and start with RESET_LOCAL_BACKEND=true.`
	);
}

/**
 * Opens the run directory before any test writes. `deleteKilledRun` deletes what a
 * killed run left on the local test backend. Fails while another run is going, and
 * while the directory of a killed run on a deployed backend remains: that directory
 * is the only record of what the run left there.
 */
export async function openOwnedTestData(
	backend: { url: string; local: boolean },
	deleteKilledRun: (ledger: string) => Promise<void>
): Promise<string> {
	mkdirSync(authDirectory, { recursive: true });
	// Two runs that start together would otherwise both find no other run.
	return withCheckoutLock(authDirectory, async () => {
		if (existsSync(legacyLedger))
			throw new Error(
				'Unfinished E2E cleanup: recover e2e/.auth/owned-test-data.json from an earlier checkout before starting another run'
			);
		const deployed = ledgersIn(deployedRoot);
		const killed = backend.local ? ledgersIn(localRoot()) : [];
		for (const ledger of [...deployed, ...killed]) assertRunEnded(ledger);
		if (deployed.length)
			throw new Error(
				[
					'Unfinished E2E cleanup: a deployed backend may still hold the accounts of an earlier run.',
					'Delete them with the AUTH_E2E_TEST_SECRET of that backend, in apps/web:',
					...deployed.map((ledger) => `  ${recoveryCommand(ledger)}`)
				].join('\n')
			);
		for (const ledger of killed) await deleteKilledRun(ledger);

		const ledger = join(backend.local ? localRoot() : deployedRoot, randomUUID());
		mkdirSync(ledger, { recursive: true });
		writeAtomically(processFile(ledger), currentProcess());
		if (!backend.local) writeFileSync(backendUrlFile(ledger), backend.url);
		// Playwright starts workers after global setup, so they inherit this variable.
		process.env[LEDGER_ENV] = ledger;
		return ledger;
	});
}

function recordInWorker(change: (attempt: OwnedAttempt) => void) {
	const ledger = ownedLedger();
	const workerIndex = Number(process.env.TEST_WORKER_INDEX);
	if (!ledger || !Number.isInteger(workerIndex))
		throw new Error('E2E ownership was not initialized');
	const file = join(ledger, `w${workerIndex}.json`);
	const attempt: OwnedAttempt = existsSync(file)
		? decodeOwnedAttempt(JSON.parse(readFileSync(file, 'utf8')))
		: {
				runId: basename(ledger),
				workerIndex,
				userEmails: [],
				recipientEmails: [],
				supportOwners: [],
				supportThreadIds: [],
				fixtures: []
			};
	change(attempt);
	writeAtomically(file, attempt);
}

// The rename replaces the file in one step, so a reader never sees half a ledger.
function writeAtomically(file: string, value: unknown) {
	const temporary = `${file}.${process.pid}.tmp`;
	writeFileSync(temporary, JSON.stringify(value));
	renameSync(temporary, file);
}

/** Records an E2E email before the request that creates its account or recipient row. */
export function ownTestEmail(
	email: string,
	kind: 'recipientEmails' | 'userEmails' = 'recipientEmails'
) {
	if (!email.endsWith('@e2e.example.com')) throw new Error('Only E2E emails may be owned');
	recordInWorker((attempt) => {
		if (!attempt[kind].includes(email)) attempt[kind].push(email);
	});
}

/** Records an anonymous support ID before the first thread is created for it. */
export function ownAnonymousSupportOwner(anonymousUserId: string) {
	if (!isAnonymousUser(anonymousUserId)) throw new Error('Only anonymous support IDs may be owned');
	recordInWorker((attempt) => {
		if (!attempt.supportOwners.includes(anonymousUserId))
			attempt.supportOwners.push(anonymousUserId);
	});
}

/** Records support thread IDs right after they are created, before any cleanup can hide them. */
export function ownSupportThreads(threadIds: readonly string[]) {
	recordInWorker((attempt) => {
		for (const threadId of threadIds)
			if (!attempt.supportThreadIds.includes(threadId)) attempt.supportThreadIds.push(threadId);
	});
}

/**
 * Records a test-only fixture and returns the token its seed mutation stamps on
 * every row it writes. Call it before the seed.
 */
export function ownFixture(claim: FixtureClaim): string {
	const token = `e2e-fixture-${randomUUID()}`;
	recordInWorker((attempt) => attempt.fixtures.push({ ...claim, token }));
	return token;
}

/**
 * Reads every attempt file of the run, including those of workers that died.
 * Throws when the run's directory is gone: that is lost recovery state, not a
 * run that owned nothing.
 */
export function readOwnedRun(ledger: string): OwnedAttempt[] {
	if (!existsSync(ledger)) throw new Error(`E2E ownership ledger ${shown(ledger)} is missing`);
	return readdirSync(ledger)
		.filter((name) => /^w\d+\.json$/.test(name))
		.map((name) => decodeOwnedAttempt(JSON.parse(readFileSync(join(ledger, name), 'utf8'))));
}

const teardownState = Schema.Struct({
	/** Anonymous IDs plus the user IDs of owned accounts. */
	supportOwners: Schema.Array(Schema.String),
	/** Every support thread teardown found under those owners. */
	supportThreadIds: Schema.Array(Schema.String)
});
export type TeardownState = typeof teardownState.Type;
const teardownFile = (ledger: string) => join(ledger, 'teardown.json');

/**
 * Keeps what teardown resolved before it deleted anything. A rerun after a
 * failed cleanup can no longer resolve deleted accounts or find threads whose
 * app rows are gone, so it reads their IDs from here.
 */
export function rememberTeardownState(ledger: string, state: TeardownState) {
	writeAtomically(teardownFile(ledger), state);
}

export function rememberedTeardownState(ledger: string): TeardownState {
	const file = teardownFile(ledger);
	return existsSync(file)
		? Schema.decodeUnknownSync(teardownState)(JSON.parse(readFileSync(file, 'utf8')))
		: { supportOwners: [], supportThreadIds: [] };
}

/** Removes the run directory once teardown has read back that nothing owned remains. */
export function finishOwnedRun(ledger: string) {
	rmSync(ledger, { recursive: true, force: true });
}
