/**
 * Holds one conversation with the installed `@convex-dev/agent` on a real local Convex backend:
 * a streamed reply, a tool call, an approval, its continuation and a stop.
 *
 *   bun run --filter @repo/web check:agent
 *
 * The app is deployed from a private copy of the checkout with its own storage, plus the
 * functions in `agentCheck.fixtures.ts`, which replace the model. The backend, the Node process
 * it starts and every deploy run in one process group that ends with this command.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LOCAL_CONVEX_PATIENT_LIMITS } from '@repo/backend/scripts/local-convex-binary.ts';
import {
	createPrivateCheckout,
	removePrivateCheckout
} from '@repo/tooling/testing/src/private-checkout.ts';
import { runCommand } from './process/command-runner';

const RUN_LIMIT_MS = 10 * 60_000;
/** Git ignores what these scripts write, so the private copy lacks it. */
const GENERATORS = [
	['packages/backend', 'codegen'],
	['packages/emails', 'build:emails']
];
const FUNCTIONS = '../confect/aiChat/__tests__/agentCheck.fixtures';

async function main(): Promise<number> {
	const { values } = parseArgs({ options: { checkout: { type: 'string' } } });
	if (!values.checkout) throw new Error('Pass the repository root with --checkout <dir>');
	const interrupt = new AbortController();
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
		process.on(signal, () => interrupt.abort());
	}
	const checkout = createPrivateCheckout('agent-check-', path.resolve(values.checkout));
	try {
		const backend = path.join(checkout.repository, 'packages/backend');
		writeFileSync(path.join(backend, 'convex/agentCheck.ts'), `export * from '${FUNCTIONS}';\n`);
		for (const [workspace, script] of GENERATORS) {
			const generated = await runCommand({
				command: process.execPath,
				args: ['run', '--cwd', path.join(checkout.repository, workspace!), script!],
				env: { DO_NOT_TRACK: '1' },
				signal: interrupt.signal
			});
			if (!generated.ok) {
				console.error(generated.diagnostic);
				return 1;
			}
		}
		const result = await runCommand({
			command: process.execPath,
			args: [
				fileURLToPath(import.meta.resolve('./agent-check/conversation.ts')),
				backend,
				checkout.directory,
				String(process.pid)
			],
			// `CI` keeps the Convex CLI from reporting to Sentry, `DISABLE_BEACON` the backend from
			// reporting to Convex, `DO_NOT_TRACK` Varlock from reporting to its own service.
			env: {
				DO_NOT_TRACK: '1',
				CI: '1',
				DISABLE_BEACON: 'true',
				TMPDIR: checkout.directory,
				TEMP: checkout.directory,
				TMP: checkout.directory,
				...LOCAL_CONVEX_PATIENT_LIMITS
			},
			output: 'inherit',
			timeoutMs: RUN_LIMIT_MS,
			killTreeOnExit: true,
			signal: interrupt.signal
		});
		if (!result.ok && (result.kind !== 'non_zero_exit' || result.signal)) {
			console.error(`The agent check ended early: ${result.signal ?? result.kind}`);
		}
		return result.ok ? 0 : 1;
	} finally {
		removePrivateCheckout(checkout);
	}
}

process.exit(await main());
