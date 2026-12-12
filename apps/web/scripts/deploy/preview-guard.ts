/**
 * One Convex preview per branch, shared by the builds of one generation.
 *
 * A generation is a commit plus the build's site URL. The preview's
 * `PREVIEW_GENERATION` environment variable names the generation that may use
 * it. A build claims the branch preview without deleting it (`--preview-name`),
 * and this module's entry runs as the `--cmd` of that deploy, after the claim
 * and before the push: it marks an unmarked preview, and refuses a preview of
 * another generation or a commit that is no longer the branch head. A build
 * deletes a preview only by the name it observed, before its claim.
 */
import { randomUUID } from 'node:crypto';
import { spawnInCallerGroup } from '../process/command-runner';
import { buildCommit, readBranchHead, type HeadRead } from '../release/branch-head';
import {
	commandError,
	createDeploymentExecution,
	DeploymentError,
	throwIfStopped,
	type DeploymentExecution
} from '../release/execution';
import { detectPlatform } from './platform';
import type { PreviewPushState } from './prune-previews';
import { stripAnsi } from '../release/utils';

export const GENERATION_ENV = 'DEPLOY_PREVIEW_GENERATION';
export const MARKER = 'PREVIEW_GENERATION';
export const GUARD_COMMAND = 'bun scripts/deploy/preview-guard.ts';
export const GUARD_REFUSAL = /^preview-guard: refused \(/m;

const COMMIT =
	/^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const DASHBOARD_URL = /^https:\/\/dashboard\.convex\.dev\/d\/([a-z0-9-]+)$/;
const CONVEX_CLOUD_URL = /^https:\/\/([a-z0-9-]+)(?:\.[a-z0-9-]+)?\.convex\.cloud\/?$/;

export interface Generation {
	readonly commit: string;
	readonly siteUrl: string;
	readonly value: string;
}

export function parseGeneration(value: string): Generation | null {
	if (!/^[\x21-\x7e]+ [\x21-\x7e]+$/.test(value)) return null;
	const [commit, siteUrl] = value.split(' ') as [string, string];
	if (!COMMIT.test(commit)) return null;
	if (!URL.canParse(siteUrl) || new URL(siteUrl).protocol !== 'https:') return null;
	return { commit, siteUrl, value };
}

/** A build without a commit SHA gets one random UUID, which no head read matches. */
export function buildGeneration(env: NodeJS.ProcessEnv, siteUrl: string | null): Generation {
	const generation = parseGeneration(`${buildCommit(env) ?? randomUUID()} ${siteUrl}`);
	if (!generation) {
		throw new DeploymentError(
			'configuration',
			'A preview build needs an https site URL to name its preview generation.'
		);
	}
	return generation;
}

function deletedTarget(name: string): DeploymentError {
	return new DeploymentError('command_failed', `DeploymentNotFound: preview ${name} was deleted.`);
}

export type MarkerRead =
	{ kind: 'deleted' } | { kind: 'absent' } | { kind: 'marked'; generation: Generation };

export async function readMarker(
	name: string,
	execution: DeploymentExecution,
	timeoutMs?: number
): Promise<MarkerRead> {
	const result = await execution.run({
		command: 'bunx',
		args: ['convex', 'env', 'get', MARKER, '--deployment-name', name],
		timeoutMs
	});
	throwIfStopped(result);
	const stderr = stripAnsi(result.stderr);
	if (!result.ok) {
		if (/\bDeploymentNotFound\b/.test(`${result.stdout}\n${stderr}`)) return { kind: 'deleted' };
		throw commandError(`Could not read ${MARKER} of preview ${name}.`, result);
	}
	if (stderr.includes(`Environment variable "${MARKER}" not found`)) return { kind: 'absent' };
	const value = result.stdout.replace(/\n$/, '').split('\n').at(-1);
	if (!value) {
		throw new DeploymentError(
			'command_failed',
			`Reading ${MARKER} of preview ${name} printed no value.`
		);
	}
	const generation = parseGeneration(value);
	if (!generation) {
		throw new DeploymentError('configuration', `Preview ${name} carries a malformed ${MARKER}.`);
	}
	return { kind: 'marked', generation };
}

/** The deployment name of the branch's preview, or null when the branch has none. */
export async function lookupPreview(
	branch: string,
	execution: DeploymentExecution
): Promise<string | null> {
	const result = await execution.run({
		command: 'bunx',
		args: ['convex', 'dashboard', '--no-open', '--preview-name', branch]
	});
	throwIfStopped(result);
	if (!result.ok) {
		if (/\bPreviewNotFound\b/.test(stripAnsi(`${result.stdout}\n${result.stderr}`))) return null;
		throw commandError(`Could not look up the Convex preview of ${branch}.`, result);
	}
	const name = stripAnsi(result.stdout).trim().match(DASHBOARD_URL)?.[1];
	if (!name) {
		throw new DeploymentError(
			'command_failed',
			`The Convex preview lookup of ${branch} printed no dashboard URL.`
		);
	}
	return name;
}

export type Observation =
	| { kind: 'none' }
	| { kind: 'marked'; name: string; generation: Generation }
	| { kind: 'unmarked'; name: string; pushed: boolean };

/**
 * An unmarked preview that a push reached is read a second time: a build of
 * this protocol stores its marker before it pushes.
 */
export async function observePreview(
	branch: string,
	execution: DeploymentExecution,
	readPushState: (name: string) => Promise<PreviewPushState | null>
): Promise<Observation> {
	const name = await lookupPreview(branch, execution);
	if (!name) return { kind: 'none' };
	const first = await readMarker(name, execution);
	if (first.kind === 'deleted') return { kind: 'none' };
	if (first.kind === 'marked') return { kind: 'marked', name, generation: first.generation };
	const state = await readPushState(name);
	if (!state) return { kind: 'none' };
	if (!state.pushed) return { kind: 'unmarked', name, pushed: false };
	const second = await readMarker(name, execution);
	if (second.kind === 'deleted') return { kind: 'none' };
	if (second.kind === 'marked') return { kind: 'marked', name, generation: second.generation };
	return { kind: 'unmarked', name, pushed: true };
}

export type Decision =
	{ kind: 'claim' } | { kind: 'delete'; name: string } | { kind: 'superseded'; reason: string };

export function decide(
	observation: Observation,
	generation: Generation,
	attempt: number
): Decision {
	switch (observation.kind) {
		case 'none':
			return { kind: 'claim' };
		case 'unmarked':
			return observation.pushed ? { kind: 'delete', name: observation.name } : { kind: 'claim' };
		case 'marked': {
			const marker = observation.generation;
			if (marker.value === generation.value) return { kind: 'claim' };
			if (marker.commit !== generation.commit || attempt === 1) {
				return { kind: 'delete', name: observation.name };
			}
			return {
				kind: 'superseded',
				reason: `A build of this commit for ${marker.siteUrl} uses preview ${observation.name}.`
			};
		}
	}
}

export interface GuardDeadlines {
	commandMs: number;
	headReadMs: number;
}

export const GUARD_DEADLINES: GuardDeadlines = { commandMs: 60_000, headReadMs: 30_000 };

export type GuardResult = { kind: 'pass' } | { kind: 'refused'; reason: string };

/**
 * Runs between the claim and the push. The marker is written only after a head
 * read that did not name another commit, and the push follows only a second
 * head read and a read of this generation's marker.
 */
export async function guardPreview(
	execution: DeploymentExecution,
	target: { convexUrl: string; generation: Generation; branch: string },
	report: (line: string) => void,
	deadlines: GuardDeadlines = GUARD_DEADLINES
): Promise<GuardResult> {
	const name = target.convexUrl.match(CONVEX_CLOUD_URL)?.[1];
	if (!name) {
		throw new DeploymentError('configuration', 'CONVEX_URL names no Convex cloud deployment.');
	}
	const generation = target.generation.value;
	const marker = async () => {
		const read = await readMarker(name, execution, deadlines.commandMs);
		if (read.kind === 'deleted') throw deletedTarget(name);
		return read;
	};
	const head = async (): Promise<HeadRead> => {
		const read = await readBranchHead(
			target.branch,
			target.generation.commit,
			execution,
			deadlines.headReadMs
		);
		report(`preview-guard: head ${read}`);
		return read;
	};
	const moved: GuardResult = { kind: 'refused', reason: 'another commit is the branch head' };

	const first = await marker();
	if (first.kind === 'marked' && first.generation.value !== generation) {
		return { kind: 'refused', reason: 'the preview carries another generation' };
	}
	if ((await head()) === 'other') return moved;
	if (first.kind === 'absent') {
		const result = await execution.run({
			command: 'bun',
			args: ['x', 'convex', 'env', 'set', '--deployment-name', name, MARKER, generation],
			timeoutMs: deadlines.commandMs
		});
		throwIfStopped(result);
		if (!result.ok) {
			if (/\bDeploymentNotFound\b/.test(stripAnsi(`${result.stdout}\n${result.stderr}`))) {
				throw deletedTarget(name);
			}
			throw commandError(`Could not write ${MARKER} of preview ${name}.`, result);
		}
		report(`preview-guard: marked ${name}`);
	}
	if ((await head()) === 'other') return moved;
	const last = await marker();
	if (last.kind !== 'marked' || last.generation.value !== generation) {
		return { kind: 'refused', reason: 'another build marked the preview' };
	}
	return { kind: 'pass' };
}

/** The `--cmd` entry: exit 1 with the refusal line, any other failure without it. */
export async function runPreviewGuard(
	execution: DeploymentExecution,
	report: (line: string) => void,
	deadlines: GuardDeadlines = GUARD_DEADLINES
): Promise<number> {
	try {
		const generation = parseGeneration(execution.env[GENERATION_ENV] ?? '');
		const branch = detectPlatform(execution.env).gitRef;
		if (!generation || !branch) {
			throw new DeploymentError(
				'configuration',
				`The preview guard runs only as the --cmd of a preview deploy with ${GENERATION_ENV}.`
			);
		}
		const result = await guardPreview(
			execution,
			{ convexUrl: execution.env.CONVEX_URL ?? '', generation, branch },
			report,
			deadlines
		);
		if (result.kind === 'refused') {
			report(`preview-guard: refused (${result.reason})`);
			return 1;
		}
		return 0;
	} catch (error) {
		report(
			error instanceof DeploymentError
				? `[${error.code}] ${error.message}`
				: 'preview-guard failed unexpectedly.'
		);
		return 2;
	}
}

/**
 * The guard runs in the process group of the `convex deploy` child. Its
 * commands stay in that group, so the parent's signal reaches them, and a
 * command past its deadline ends the whole group before the push.
 */
export async function main(deadlines: GuardDeadlines = GUARD_DEADLINES): Promise<number> {
	const execution = createDeploymentExecution(
		process.platform === 'win32'
			? {}
			: {
					runner: {
						spawn: spawnInCallerGroup,
						killProcessTree: () => {
							process.kill(0, 'SIGKILL');
						}
					}
				}
	);
	return runPreviewGuard(execution, (line) => console.error(line), deadlines);
}

if (import.meta.main) {
	process.exitCode = await main();
}
