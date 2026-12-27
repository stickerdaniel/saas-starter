import { describe, expect, it, spyOn } from 'bun:test';
import {
	latestTraffic,
	plantedAnswer,
	VERDICTS,
	verdicts,
	type Answer,
	type Attempt,
	type Reading
} from './sequence.ts';
import { NOTE_DASH } from './tests/alchemy-lines.ts';

const MARKER = 'sequence-5f0c6a1e-7d2b-4c3a-9e8f-1a2b3c4d5e6f';
const SHA = '54c8cfcbc98d1a62d09d07f5ef8791fe154c6f3c';

const line = (fqn: string, text: string, level = 'INFO') =>
	`[02:17:31.128] ${level}: [${fqn}] ${text}`;
const failed = (fqn: string, message: string) =>
	line(fqn, `fail ${NOTE_DASH} ${message} (22.1s)`, 'ERROR');

const row = (status: string, hash: string) => JSON.stringify({ status, attr: { hash } });

const deployed: Reading = {
	rows: {
		Functions: row('updated', 'f1'),
		AfterPush: row('updated', 'a1'),
		Web: row('updated', 'w1')
	},
	traffic: '7f8a1c52-0e3b-4c0d-9a51-3c2f1b6d9e40@100',
	served: SHA
};

const notServed: Answer = {
	kind: 'not served',
	detail: "answered 404: Could not find public function for 'sequenceRehearsal:marker'"
};

const attempt = (log: readonly string[], after: Reading, answer: Answer): Attempt => ({
	marker: MARKER,
	exit: 1,
	log: log.join('\n'),
	before: deployed,
	after,
	answer
});

const failing = (run: Attempt) =>
	verdicts(run)
		.filter((verdict) => !verdict.passed)
		.map((verdict) => verdict.name);

describe('failed web build rehearsal', () => {
	it('fails the graph that pushes and migrates before it builds the web app', () => {
		const run = attempt(
			[
				line('Functions', 'updating'),
				line('Functions', 'Pushing functions...'),
				line('Functions', 'updated (24.9s)'),
				line('AfterPush', 'updating'),
				line('AfterPush', 'updated (3.0s)'),
				line('Web', 'updating'),
				line('Web', `$ bun -e "console.log('${MARKER}'); process.exit(3)"`),
				line('Web', MARKER),
				failed('Web', 'afterBuild `bun run postbuild` exited with code 3')
			],
			{
				...deployed,
				rows: {
					Functions: row('updated', 'f2'),
					AfterPush: row('updated', 'a2'),
					Web: row('updating', 'w1')
				}
			},
			{ kind: 'served' }
		);
		expect(failing(run)).toEqual([VERDICTS[1], VERDICTS[2], VERDICTS[4]]);
	});

	it('passes a build that fails before the push and leaves every row unchanged', () => {
		const cause = 'CommandError: bun ../../infra/web-build.ts exited with code 1';
		const run = attempt(
			[
				line('WebBuild', 'creating'),
				line('WebBuild', MARKER),
				failed('WebBuild', cause),
				failed('Functions', cause),
				failed('AfterPush', cause),
				failed('Web', cause)
			],
			deployed,
			notServed
		);
		expect(failing(run)).toEqual([]);
	});

	it('fails a deploy that stopped before the build ran the planted postbuild', () => {
		const cause = 'CommandError: bun apps/web/scripts/release/prepare.ts exited with code 1';
		const run = attempt(
			['Prepare', 'WebBuild', 'Functions', 'AfterPush', 'Web'].map((fqn) => failed(fqn, cause)),
			deployed,
			notServed
		);
		expect(failing(run)).toEqual([VERDICTS[1]]);
	});

	it('fails when Convex gave no answer for the planted function', () => {
		const run = attempt([line('WebBuild', MARKER), failed('WebBuild', 'exit 1')], deployed, {
			kind: 'no answer'
		});
		expect(failing(run)).toEqual([VERDICTS[4]]);
	});
});

describe('planted function answer', () => {
	it('counts a Convex server error as no answer', async () => {
		const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('Service Unavailable', { status: 503 })
		);
		try {
			expect(await plantedAnswer('https://stage.convex.cloud', MARKER)).toEqual({
				kind: 'no answer'
			});
		} finally {
			fetch.mockRestore();
		}
	});
});

describe('the Worker traffic', () => {
	it('reads the newest deployment from the Cloudflare envelope', () => {
		const deployment = (id: string, created_on: string, versions: readonly object[]) => ({
			id,
			created_on,
			source: 'api',
			strategy: 'percentage',
			versions
		});
		expect(
			latestTraffic({
				success: true,
				errors: [],
				messages: [],
				result: {
					deployments: [
						deployment('d-1', '2026-12-09T08:00:00.000000Z', [
							{ version_id: 'v-1', percentage: 100 }
						]),
						deployment('d-2', '2026-12-09T09:00:00.000000Z', [
							{ version_id: 'v-3', percentage: 10 },
							{ version_id: 'v-2', percentage: 90 }
						])
					]
				}
			})
		).toBe('v-2@90 v-3@10');
	});
});
