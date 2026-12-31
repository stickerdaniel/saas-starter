import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as v from 'valibot';
import { convexVite } from 'convex-vite';
import { createServer } from 'vite';
import {
	LOCAL_CONVEX_BINARY_ASSETS,
	LOCAL_CONVEX_BINARY_VERSION,
	LOCAL_CONVEX_READY_TIMEOUT_MS
} from '@repo/backend/scripts/local-convex-binary.ts';
import type { Conversation } from '@repo/backend/testing/confect/aiChat/__tests__/agentCheck.fixtures.ts';
import { required } from '@repo/tooling/src/required.ts';

const DEPLOY_LIMIT_MS = 6 * 60_000;
const STEP_LIMIT_MS = 45_000;
const CALL_LIMIT_MS = 120_000;
const HEAD = 'I checked the system. ';
const LOOKED_UP = 'Order A-17 is packed.';
const CANCELLED = 'Order A-17 is cancelled.';

type Shown = Conversation['shown'][number];
type Call = <T = string>(
	kind: 'query' | 'mutation' | 'action',
	name: string,
	args?: Record<string, string | number>
) => Promise<T>;

const answerSchema = v.variant('status', [
	v.object({ status: v.literal('success'), value: v.any() }),
	v.object({ status: v.literal('error'), errorMessage: v.string() })
]);

const installed = (name: string): string =>
	JSON.parse(readFileSync(createRequire(import.meta.url).resolve(`${name}/package.json`), 'utf8'))
		.version;

/** Ends this process group once the command that owns it is gone and can no longer do so. */
function endWithOwner(owner: number, directory: string) {
	setInterval(() => {
		if (process.ppid === owner || process.platform === 'win32') return;
		rmSync(directory, { recursive: true, force: true });
		process.kill(-process.pid, 'SIGKILL');
	}, 1_000).unref();
}

async function startBackend(projectDir: string, directory: string): Promise<Call> {
	const stateDir = path.join(directory, 'state');
	const log: string[] = [];
	const { promise: started, resolve, reject } = Promise.withResolvers<void>();
	const fail = () => reject(new Error(`The local backend failed:\n${log.join('\n')}`));
	const server = await createServer({
		configFile: false,
		envFile: false,
		root: directory,
		logLevel: 'error',
		server: { middlewareMode: true, ws: false },
		plugins: [
			convexVite({
				backend: { version: LOCAL_CONVEX_BINARY_VERSION, assets: LOCAL_CONVEX_BINARY_ASSETS },
				projectDir,
				stateDir,
				readyTimeoutMs: LOCAL_CONVEX_READY_TIMEOUT_MS,
				deployTimeoutMs: DEPLOY_LIMIT_MS,
				watch: false,
				env: () => ({
					BETTER_AUTH_SECRET: crypto.randomUUID(),
					SITE_URL: 'http://localhost',
					CAPABILITY_PROFILE: 'test'
				}),
				log: (line) => log.push(line),
				onStartup: (outcome) => (outcome === 'success' ? resolve() : setTimeout(fail)),
				onBackendExit: fail
			})
		]
	});
	await started;
	const { adminKey } = JSON.parse(readFileSync(path.join(stateDir, 'keys.json'), 'utf8'));
	const url = server.config.env.VITE_CONVEX_URL;
	return async (kind, name, args = {}) => {
		const response = await fetch(`${url}/api/${kind}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Convex ${adminKey}` },
			body: JSON.stringify({ path: `agentCheck:${name}`, args, format: 'json' }),
			signal: AbortSignal.timeout(CALL_LIMIT_MS)
		});
		const answer = v.parse(answerSchema, await response.json());
		if (answer.status === 'error') throw new Error(answer.errorMessage);
		return answer.value;
	};
}

async function converse(call: Call) {
	const threadId = await call('mutation', 'start');
	const read = () => call<Conversation>('query', 'conversation', { threadId });
	const newest = async () => required((await read()).shown.at(-1), 'newest message');
	const reply = (promptMessageId: string) => {
		const running = call<null>('action', 'reply', { threadId, promptMessageId });
		running.catch(() => {});
		return running;
	};
	const ask = (prompt: string) => call('mutation', 'ask', { threadId, prompt });

	/** The newest message once `matches` holds, or the reply's own error if that comes first. */
	async function during(running: Promise<null>, matches: (message: Shown) => boolean) {
		let ended = false;
		void running.then(
			() => (ended = true),
			() => (ended = true)
		);
		const deadline = Date.now() + STEP_LIMIT_MS;
		for (;;) {
			const last = ended;
			const message = await newest();
			if (matches(message)) return message;
			if (last) await running;
			if (last || Date.now() > deadline) {
				assert.fail(`The streaming reply never matched. Newest: ${JSON.stringify(message)}`);
			}
			await sleep(50);
		}
	}
	const streaming =
		(beginning: string) =>
		({ role, status, text }: Shown) =>
			role === 'assistant' && status === 'streaming' && text.startsWith(beginning);

	const lookup = reply(await ask('lookup'));
	const partial = await during(lookup, streaming('I checked'));
	assert.ok(HEAD.startsWith(partial.text), `The stream shows "${partial.text}"`);
	console.log(`ok  the reply streams: "${partial.text.trim()}"`);
	await call('mutation', 'release', { threadId });
	await lookup;
	const lookedUp = await newest();
	assert.deepEqual(lookedUp, {
		order: 0,
		role: 'assistant',
		status: 'success',
		text: HEAD + LOOKED_UP,
		tools: [
			{ type: 'tool-lookupOrder', state: 'output-available', report: LOOKED_UP, approvalId: null }
		]
	});
	console.log('ok  the tool ran and the model received its result');

	await reply(await ask('cancel'));
	const waiting = await newest();
	const approvalId = required(waiting.tools[0]?.approvalId ?? undefined, 'approval request');
	const cancellation = { type: 'tool-cancelOrder', approvalId };
	assert.deepEqual(waiting.tools, [{ ...cancellation, state: 'approval-requested', report: null }]);
	console.log('ok  the tool waits for approval');

	await reply(await call('mutation', 'approve', { threadId, approvalId }));
	const continued = await newest();
	assert.deepEqual(continued, {
		order: 1,
		role: 'assistant',
		status: 'success',
		text: HEAD + CANCELLED,
		tools: [{ ...cancellation, state: 'output-available', report: CANCELLED }]
	});
	console.log('ok  the approved tool ran and the reply continued');

	const endless = reply(await ask('endless'));
	const { order } = await during(endless, streaming('and so on'));
	assert.equal(await call<boolean>('mutation', 'stop', { threadId, order }), true);
	await assert.rejects(endless, /stopped by the check/);
	console.log('ok  the stop ended the reply');

	const { stored } = await read();
	assert.deepEqual(
		stored.map(({ order, role, status, parts }) => [order, role, status, ...parts].join(' ')),
		[
			'0 user success text',
			'0 assistant success tool-call',
			'0 tool success tool-result',
			'0 assistant success text',
			'1 user success text',
			'1 assistant success tool-call tool-approval-request',
			'1 tool success tool-approval-response tool-result',
			'1 assistant success text',
			'2 user success text',
			'2 assistant failed text'
		]
	);
	assert.match(required(stored.at(-1), 'stopped reply').text, /^and so on/);
	console.log(`ok  ${stored.length} messages are stored, the stopped reply with its text`);
}

const [projectDir, directory, owner] = process.argv.slice(2);
endWithOwner(
	Number(required(owner, 'process id of the owner')),
	required(directory, 'run directory')
);
console.log(
	`@convex-dev/agent ${installed('@convex-dev/agent')}, ai ${installed('ai')}, convex ${installed('convex')}`
);
try {
	const call = await startBackend(
		required(projectDir, 'project directory'),
		required(directory, 'run directory')
	);
	console.log('ok  the app is deployed on a local backend');
	await converse(call);
	process.exit(0);
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}
