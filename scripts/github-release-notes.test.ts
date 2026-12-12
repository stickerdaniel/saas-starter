import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

interface Step {
	id?: string;
	name?: string;
	run?: string;
}

interface Release {
	workflow: string;
	producer: string;
	producerLabel: string;
	tag: string;
	distTags: boolean;
}

const WORKFLOWS = path.resolve(import.meta.dirname, '../.github/workflows');

const RELEASES = (
	[
		{
			workflow: 'publish-eslint-plugin.yml',
			producer: 'pack',
			producerLabel: 'pack job',
			tag: 'eslint-plugin-saas-starter@0.2.0',
			distTags: true
		},
		{
			workflow: 'create-saas-starter.yml',
			producer: 'release-gate',
			producerLabel: 'release gate',
			tag: 'create-saas-starter@0.4.0',
			distTags: false
		}
	] satisfies Release[]
).filter((release) => existsSync(path.join(WORKFLOWS, release.workflow)));

function steps(release: Release) {
	const workflow = parseYaml(readFileSync(path.join(WORKFLOWS, release.workflow), 'utf8')) as {
		jobs: Record<string, { steps: Step[] }>;
	};
	const script = (job: string, find: (step: Step) => boolean): string => {
		const run = workflow.jobs[job]!.steps.find(find)?.run;
		expect(run, `${release.workflow} ${job} lacks the step`).toBeDefined();
		return run!;
	};
	return {
		record: script(release.producer, (step) => step.id === 'notes'),
		require: script('github-release', (step) => step.name === 'Require the recorded release notes'),
		create: script(
			'github-release',
			(step) => step.name === 'Create the GitHub release from the composed notes'
		)
	};
}

const SHA = 'a'.repeat(40);
const NOTES = '## Features\n\n- Ship a rule ([#1](https://github.com/o/r/pull/1)) by @someone\n';

const GH_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_LOG"
command="$1 $2"
tag="$3"
case "$command" in
  "release view") [ -f "$GH_RELEASES/$tag" ] ;;
  "api repos/$GH_REPO/releases/tags/"*) jq -Rs '{body: .}' "$GH_RELEASES/\${2##*/}" ;;
  "release create")
    [ -z "\${GH_CREATE_FAIL:-}" ] || exit 1
    while [ $# -gt 0 ]; do
      [ "$1" != --notes-file ] || cp "$2" "$GH_RELEASES/$tag"
      shift
    done ;;
  *) exit 2 ;;
esac
`;

interface Witness {
	artifactId: string;
	sha256: string;
}

let root: string;
let store: Map<string, Buffer>;
let downloads: string[];
let nextId: number;

beforeEach(({ skip }) => {
	if (process.platform === 'win32') skip('The release steps are bash with sha256sum.');
	root = mkdtempSync(path.join(tmpdir(), 'release-notes-'));
	for (const directory of ['bin', 'releases']) mkdirSync(path.join(root, directory));
	writeFileSync(path.join(root, 'bin/gh'), GH_STUB);
	chmodSync(path.join(root, 'bin/gh'), 0o755);
	store = new Map();
	downloads = [];
	nextId = 1000;
});

afterEach(() => {
	if (root) rmSync(root, { recursive: true, force: true });
});

function bash(source: string, environment: Record<string, string>) {
	const file = path.join(root, 'step.sh');
	writeFileSync(file, source);
	return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], {
		cwd: root,
		encoding: 'utf8',
		env: {
			PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
			GH_LOG: path.join(root, 'gh.log'),
			GH_RELEASES: path.join(root, 'releases'),
			...environment
		}
	});
}

const ghCalls = () => {
	const file = path.join(root, 'gh.log');
	return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe.each(RELEASES)('$workflow release notes transport', (spec) => {
	const { record, require: requireNotes, create } = steps(spec);
	const TAG = spec.tag;

	// One producer attempt: compose, upload with overwrite, record. The upload
	// replaces the run's earlier release-notes artifact under a new id.
	function produce(notes: string, attempt: number): Witness & { summary: string } {
		const temp = path.join(root, `producer-${attempt}`);
		mkdirSync(temp);
		writeFileSync(path.join(temp, 'notes.md'), notes);
		store.clear();
		const artifactId = String(nextId++);
		store.set(artifactId, readFileSync(path.join(temp, 'notes.md')));
		const output = path.join(temp, 'output');
		const summary = path.join(temp, 'summary');
		const result = bash(record, {
			RUNNER_TEMP: temp,
			ARTIFACT_ID: artifactId,
			GITHUB_OUTPUT: output,
			GITHUB_STEP_SUMMARY: summary,
			GITHUB_RUN_ATTEMPT: String(attempt)
		});
		expect(result.status, result.stderr).toBe(0);
		const sha256 = /^sha256=([0-9a-f]{64})$/m.exec(readFileSync(output, 'utf8'))?.[1];
		expect(sha256).toBeDefined();
		return { artifactId, sha256: sha256!, summary: readFileSync(summary, 'utf8') };
	}

	// One github-release attempt. The download writes nothing for an unknown id,
	// so the create step must fail on its own.
	function release(witness: Witness, options: { failCreate?: boolean; distTag?: string } = {}) {
		const temp = mkdtempSync(path.join(root, 'release-'));
		const environment = {
			RUNNER_TEMP: temp,
			TAG,
			SHA,
			GH_REPO: 'o/r',
			DIST_TAG: options.distTag ?? 'latest',
			NOTES_ARTIFACT_ID: witness.artifactId,
			NOTES_SHA256: witness.sha256,
			...(options.failCreate ? { GH_CREATE_FAIL: '1' } : {})
		};
		const required = bash(requireNotes, environment);
		if (required.status !== 0) return required;
		downloads.push(witness.artifactId);
		const bytes = store.get(witness.artifactId);
		mkdirSync(path.join(temp, 'notes'));
		if (bytes) writeFileSync(path.join(temp, 'notes/notes.md'), bytes);
		return bash(create, environment);
	}

	const published = () => {
		const file = path.join(root, 'releases', TAG);
		return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
	};

	it('publishes the composed notes byte for byte and records the witness', () => {
		const witness = produce(NOTES, 1);

		const result = release(witness);

		expect(result.status, result.stderr).toBe(0);
		expect(published()).toBe(NOTES);
		expect(witness.sha256).toBe(sha256(NOTES));
		expect(witness.summary).toContain(witness.artifactId);
		expect(witness.summary).toContain(witness.sha256);
		expect(witness.summary).toContain('run attempt 1');
		expect(ghCalls().at(-1)).toContain(`release create ${TAG} --target ${SHA} --title ${TAG}`);
		expect(ghCalls().at(-1)).toMatch(/ --latest=false --prerelease=false$/);
	});

	it.runIf(spec.distTags)('marks a next dist-tag release as a prerelease', () => {
		const result = release(produce(NOTES, 1), { distTag: 'next' });

		expect(result.status, result.stderr).toBe(0);
		expect(ghCalls().at(-1)).toMatch(/ --prerelease=true$/);
	});

	it('publishes the notes of a producer retry under its new id and digest', () => {
		const first = produce(NOTES, 1);
		const retried = produce(`${NOTES}\n**New contributors 🎉** @someone\n`, 2);

		const result = release(retried);

		expect(retried.artifactId).not.toBe(first.artifactId);
		expect(retried.sha256).not.toBe(first.sha256);
		expect(retried.summary).toContain('run attempt 2');
		expect(result.status, result.stderr).toBe(0);
		expect(published()).toBe(`${NOTES}\n**New contributors 🎉** @someone\n`);
	});

	it('publishes the original producer notes on a release-job-only retry', () => {
		const witness = produce(NOTES, 1);

		expect(release(witness, { failCreate: true }).status).not.toBe(0);
		const retry = release(witness);
		const again = release(witness);

		expect(retry.status, retry.stderr).toBe(0);
		expect(published()).toBe(NOTES);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain(`${TAG} already has a release`);
		expect(ghCalls().filter((call) => call.startsWith('release create'))).toHaveLength(2);
	});

	it('keeps an existing release with other notes and warns with both digests', () => {
		const witness = produce(NOTES, 1);
		const other = '## Features\n\n- Different published notes.\n';
		writeFileSync(path.join(root, 'releases', TAG), other);

		const result = release(witness);

		expect(result.status, result.stderr).toBe(0);
		expect(published()).toBe(other);
		expect(result.stdout).toContain(
			`::warning::The ${TAG} release body has sha256 ${sha256(other)}, the notes of this run ${witness.sha256}.`
		);
		expect(ghCalls().filter((call) => call.startsWith('release create'))).toEqual([]);
	});

	it('accepts an existing release with the same notes without a warning', () => {
		const witness = produce(NOTES, 1);
		writeFileSync(path.join(root, 'releases', TAG), NOTES);

		const result = release(witness);

		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).not.toContain('::warning::');
	});

	it.each([
		['artifact id', { artifactId: '' }],
		['digest', { sha256: '' }]
	])('fails before the download on an empty %s', (_, empty) => {
		const witness = { ...produce(NOTES, 1), ...empty };

		const result = release(witness);

		expect(result.status).not.toBe(0);
		expect(downloads).toEqual([]);
		expect(ghCalls()).toEqual([]);
	});

	it('fails on a missing artifact', () => {
		const witness = produce(NOTES, 1);

		const result = release({ ...witness, artifactId: '999' });

		expect(result.status).not.toBe(0);
		expect(ghCalls()).toEqual([]);
	});

	it('fails on a digest mismatch and publishes nothing', () => {
		const witness = produce(NOTES, 1);
		store.set(witness.artifactId, Buffer.from(`${NOTES}tampered\n`));

		const result = release(witness);

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`is not the release notes the ${spec.producerLabel} recorded`);
		expect(ghCalls()).toEqual([]);
	});
});
