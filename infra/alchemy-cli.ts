import path from 'node:path';
import { STACK_NAME } from './product.ts';

export const INFRA_ROOT = import.meta.dirname;

export const ENTRY_ENV = { DO_NOT_TRACK: '1', CI: 'true', VERCEL: '' } as const;

export const ALCHEMY_CLI = [process.execPath, path.join(INFRA_ROOT, 'node_modules/.bin/alchemy')];

export const STATE_READ_ENV = {
	ALCHEMY_LOG_FORMAT: 'pretty',
	ALCHEMY_LOG_LEVEL: 'none',
	FORCE_COLOR: '0'
} as const;

export function stateJson(statePath: string, stdout: string): unknown {
	try {
		return JSON.parse(stdout) as unknown;
	} catch {
		throw new Error(`alchemy state read ${statePath} printed no JSON.`);
	}
}

async function alchemy(env: NodeJS.ProcessEnv, args: readonly string[]): Promise<string> {
	const child = Bun.spawn([...ALCHEMY_CLI, ...args], {
		cwd: INFRA_ROOT,
		env: { ...env, ...ENTRY_ENV, ...STATE_READ_ENV },
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'inherit'
	});
	const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	if (code !== 0) throw new Error(`alchemy ${args.join(' ')} exited with ${code}.`);
	return stdout;
}

export const alchemyState = async (env: NodeJS.ProcessEnv, statePath: string, reveal: boolean) =>
	stateJson(
		statePath,
		await alchemy(env, ['state', 'read', statePath, ...(reveal ? ['--reveal'] : [])])
	);

export async function stageState(env: NodeJS.ProcessEnv, stage: string): Promise<unknown> {
	const statePath = `${STACK_NAME}/${stage}`;
	return stateJson(statePath, await alchemy(env, ['state', 'read', '--recursive', statePath]));
}

export const ensureStateStore = (env: NodeJS.ProcessEnv) => alchemy(env, ['state', 'bootstrap']);

export type StateList = (path: string) => Promise<readonly string[]>;

export const stateList =
	(env: NodeJS.ProcessEnv): StateList =>
	async (path) =>
		(await alchemy(env, ['state', 'ls', ...(path ? [path] : [])]))
			.split('\n')
			.filter((line) => line.trim() !== '');

export async function recordedEntries(list: StateList): Promise<readonly string[]> {
	const roots = await list('');
	return roots.some((entry) => entry.trim() === `${STACK_NAME}/`) ? list(STACK_NAME) : [];
}
