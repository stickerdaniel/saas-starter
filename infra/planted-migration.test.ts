import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import { REPO_ROOT } from './app.ts';
import {
	MIGRATION_GATE,
	PLANTED_FAILURE,
	plantFailure,
	START_NOT_RUNNING
} from './planted-migration.ts';

const KEYED = { kind: 'hosted', deployKey: 'run-key', deployment: { kind: 'keyed' } } as const;

interface Reply {
	readonly ok: boolean;
	readonly exitCode: number;
	readonly kind?: 'non_zero_exit';
	readonly stdout: string;
	readonly stderr: string;
	readonly description: string;
	readonly diagnostic: string;
}

const reply = (stdout: string, exitCode = 0): Reply => ({
	ok: exitCode === 0,
	exitCode,
	...(exitCode !== 0 && { kind: 'non_zero_exit' }),
	stdout,
	stderr: '',
	description: 'bunx convex',
	diagnostic: ''
});

type Command = (spec: { readonly args?: readonly string[] }) => Promise<Reply>;

type Execution = {
	readonly signal: undefined;
	readonly run: Command;
	readonly retry: (
		...args: Parameters<Command>
	) => Promise<{ readonly result: Reply; readonly attempts: number }>;
};

const executionOf = (run: Command): Execution => ({
	signal: undefined,
	run,
	retry: async (spec) => ({ result: await run(spec), attempts: 1 })
});

type Gate = (target: typeof KEYED, execution: Execution) => Promise<void>;

async function runPlantedGate(
	status: string,
	gate: 'prepareAiChatHistory' | 'prepareOrganizations' = 'prepareAiChatHistory'
) {
	const file = path.join(
		REPO_ROOT,
		path.dirname(MIGRATION_GATE),
		`.planted-migration-${randomUUID()}.ts`
	);
	writeFileSync(file, plantFailure(readFileSync(path.join(REPO_ROOT, MIGRATION_GATE), 'utf8')));
	try {
		const gates: Record<typeof gate, Gate> = await import(file);
		const calls: string[][] = [];
		const outcome = await gates[gate](
			KEYED,
			executionOf(async (spec) => {
				calls.push([...(spec.args ?? [])]);
				return reply(JSON.stringify({ version: 1, status, processed: 0 }));
			})
		).catch((error: unknown) => error);
		return { calls, outcome };
	} finally {
		rmSync(file, { force: true });
	}
}

describe('the planted AI history gate', () => {
	it('restarts the migration, requires running and fails before the next poll', async () => {
		const { calls, outcome } = await runPlantedGate('running');
		expect(calls).toEqual([
			['convex', 'run', 'aiChat/activityMigration:start', '{"restart":true}']
		]);
		expect(outcome).toMatchObject({
			name: 'DeploymentError',
			code: 'configuration',
			message: PLANTED_FAILURE
		});
	});

	it('leaves the organization gate unplanted', async () => {
		const { calls, outcome } = await runPlantedGate('complete', 'prepareOrganizations');
		expect(calls).toEqual([['convex', 'run', 'organizations/provisioningMigration:start']]);
		expect(outcome).toBeUndefined();
	});

	it('fails with its own message when start does not reply running', async () => {
		const { calls, outcome } = await runPlantedGate('complete');
		expect(calls).toHaveLength(1);
		expect(outcome).toMatchObject({ name: 'DeploymentError', message: START_NOT_RUNNING });
	});

	it('refuses a gate that no longer matches the edit', () => {
		const source = readFileSync(path.join(REPO_ROOT, MIGRATION_GATE), 'utf8');
		expect(() => plantFailure(source.replace("'start' : 'status'", "'begin' : 'status'"))).toThrow(
			'no longer matches the plant: anchor 1 occurs 0 times'
		);
		expect(() => plantFailure(source.replace("progress.status === 'complete'", 'done'))).toThrow(
			'anchor 2 occurs 0 times'
		);
		expect(() => plantFailure(plantFailure(source))).toThrow('no longer matches the plant');
	});
});
