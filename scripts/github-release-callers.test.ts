import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

interface Step {
	id?: string;
	if?: string;
	uses?: string;
	with?: Record<string, unknown>;
}

interface Job {
	if?: string;
	needs?: string | string[];
	uses?: string;
	with?: Record<string, unknown>;
	outputs?: Record<string, string>;
	permissions?: Record<string, string>;
	steps?: Step[];
}

interface Workflow {
	permissions?: Record<string, string>;
	jobs: Record<string, Job>;
}

const PIN = /^stickerdaniel\/pr-guardrails@([0-9a-f]{40})$/u;
const RELEASE_PIN =
	/^stickerdaniel\/pr-guardrails\/\.github\/workflows\/github-release\.yml@([0-9a-f]{40})$/u;

const CALLERS = [
	{
		workflow: 'publish-eslint-plugin.yml',
		producer: 'pack',
		tag: 'eslint-plugin-saas-starter@${{ needs.pack.outputs.version }}',
		releaseTag: 'eslint-plugin-saas-starter@${{ steps.version.outputs.version }}',
		notesIf: "steps.version.outputs.publish == 'true'",
		flags: { latest: 'false', prerelease: "${{ needs.pack.outputs.dist-tag != 'latest' }}" }
	},
	{
		workflow: 'create-saas-starter.yml',
		producer: 'release-gate',
		tag: 'create-saas-starter@${{ needs.release-gate.outputs.version }}',
		releaseTag: 'create-saas-starter@${{ steps.gate.outputs.version }}',
		notesIf: "steps.gate.outputs.publish == 'true'",
		flags: { latest: 'false' }
	}
] as const;

const hasCreator = existsSync(path.resolve(import.meta.dirname, '../packages/create-saas-starter'));

function workflow(file: string): Workflow {
	return parseYaml(
		readFileSync(path.resolve(import.meta.dirname, '../.github/workflows', file), 'utf8')
	);
}

describe.each(
	CALLERS.filter((caller) => hasCreator || caller.workflow !== 'create-saas-starter.yml')
)('$workflow GitHub release', ({ workflow: file, producer, tag, releaseTag, notesIf, flags }) => {
	const { permissions, jobs } = workflow(file);
	const release = jobs['github-release']!;
	const notes = jobs[producer]!.steps?.find((step) => step.id === 'notes');

	it('calls the shared release workflow at the pinned pr-guardrails commit', () => {
		const actionPins = Object.values(jobs).flatMap((job) =>
			(job.steps ?? []).flatMap((step) => PIN.exec(step.uses ?? '')?.[1] ?? [])
		);
		expect(actionPins.length).toBeGreaterThan(0);
		expect(RELEASE_PIN.exec(release.uses ?? '')?.[1]).toBe(actionPins[0]);
		expect(new Set(actionPins).size).toBe(1);
	});

	it('gives only the release job contents: write, after a successful publish', () => {
		expect(permissions).toEqual({ contents: 'read' });
		expect(release.permissions).toEqual({ contents: 'write' });
		expect(release.needs).toEqual([producer, 'publish']);
		expect(release.if).toBeUndefined();
		const writers = Object.entries(jobs).filter(
			([, job]) => (job.permissions ?? permissions)?.contents === 'write'
		);
		expect(writers.map(([id]) => id)).toEqual(['github-release']);
	});

	it('releases the notes witness of the producer at the published commit', () => {
		expect(notes?.if).toBe(notesIf);
		expect(notes?.with).toMatchObject({
			check: 'release-notes',
			'release-tag': releaseTag,
			'notes-artifact': 'release-notes'
		});
		expect(jobs[producer]!.outputs).toMatchObject({
			'notes-artifact-id': '${{ steps.notes.outputs.notes-artifact-id }}',
			'notes-sha256': '${{ steps.notes.outputs.notes-sha256 }}'
		});
		expect(release.with).toEqual({
			tag,
			commit: '${{ github.sha }}',
			mode: 'create',
			'notes-artifact-id': `\${{ needs.${producer}.outputs.notes-artifact-id }}`,
			'notes-sha256': `\${{ needs.${producer}.outputs.notes-sha256 }}`,
			...flags
		});
	});
});
