import { spawnSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { interpolate, runsWhen } from './github-expression';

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
	on: Record<string, { paths?: string[] } | null>;
	permissions?: Record<string, string>;
	jobs: Record<string, Job>;
}

const PIN =
	/^stickerdaniel\/release-captain(?:\/\.github\/workflows\/([a-z-]+\.yml))?@([0-9a-f]{40})$/u;

const CALLERS = [
	{
		workflow: 'publish-eslint-plugin.yml',
		releasePr: 'release-pr-eslint-plugin.yml',
		package: 'eslint-plugin-saas-starter',
		directory: 'packages/eslint-plugin',
		producer: 'pack',
		tag: 'eslint-plugin-saas-starter@${{ needs.pack.outputs.version }}',
		releaseTag: 'eslint-plugin-saas-starter@${{ steps.version.outputs.version }}',
		notesIf: "steps.version.outputs.publish == 'true'",
		flags: { latest: 'false', prerelease: "${{ needs.pack.outputs.dist-tag != 'latest' }}" }
	},
	{
		workflow: 'create-saas-starter.yml',
		releasePr: 'release-pr-create-saas-starter.yml',
		package: 'create-saas-starter',
		directory: 'packages/create-saas-starter',
		producer: 'release-gate',
		tag: 'create-saas-starter@${{ needs.release-gate.outputs.version }}',
		releaseTag: 'create-saas-starter@${{ steps.gate.outputs.version }}',
		notesIf: "steps.gate.outputs.publish == 'true'",
		flags: { latest: 'false' }
	}
] as const;

const ROOT = path.resolve(import.meta.dirname, '..');
const WORKFLOWS = path.join(ROOT, '.github/workflows');
const callers = CALLERS.filter(({ directory }) => existsSync(path.join(ROOT, directory)));

function workflow(file: string): Workflow {
	return parseYaml(readFileSync(path.join(WORKFLOWS, file), 'utf8'));
}

const pins = (file: string) =>
	Object.values(workflow(file).jobs).flatMap((job) =>
		[job.uses, ...(job.steps ?? []).map((step) => step.uses)].flatMap((uses) => {
			const match = PIN.exec(uses ?? '');
			return match ? [{ called: match[1] ?? 'action', sha: match[2]! }] : [];
		})
	);

it('runs every part of release-captain at one commit', () => {
	const shas = readdirSync(WORKFLOWS)
		.filter((file) => /\.ya?ml$/u.test(file))
		.flatMap(pins)
		.map(({ sha }) => sha);
	expect(shas.length).toBeGreaterThan(0);
	expect(new Set(shas).size, 'one release of release-captain').toBe(1);
});

describe.each(callers)('$workflow GitHub release', (caller) => {
	const { workflow: file, producer, tag, releaseTag, notesIf, flags } = caller;
	const { permissions, jobs } = workflow(file);
	const release = jobs['github-release']!;
	const notes = jobs[producer]!.steps?.find((step) => step.id === 'notes');

	it('composes the notes, creates the release and thanks its authors through release-captain', () => {
		expect(pins(file).map(({ called }) => called)).toEqual([
			'action',
			'github-release.yml',
			'thanks.yml'
		]);
	});

	it('thanks the authors of the published section with write access to pull requests alone', () => {
		expect(jobs.thanks).toMatchObject({
			needs: [producer, 'github-release'],
			permissions: { contents: 'read', 'pull-requests': 'write' },
			with: {
				tag,
				version: `\${{ needs.${producer}.outputs.version }}`,
				changelog: `${caller.directory}/CHANGELOG.md`
			}
		});
		expect(jobs.thanks!.if).toBeUndefined();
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

describe.each(callers)('$releasePr', ({ releasePr: file, workflow: publisher, ...caller }) => {
	const { on, permissions, jobs } = workflow(file);
	const [job, ...others] = Object.values(jobs);
	const inputs = job!.with as Record<string, string>;
	const releaseFiles = inputs['release-files']!.trim().split('\n');
	const event = (
		event_name: string,
		repository = 'stickerdaniel/saas-starter',
		dryRun = false
	) => ({
		github: { event_name, repository },
		inputs: { 'dry-run': dryRun }
	});
	const runsIn = (repository: string) =>
		runsWhen(job!.if, event('push', repository), {
			success: true,
			failure: false,
			cancelled: false
		});

	it('does nothing in a fork', () => {
		expect(others).toEqual([]);
		expect(permissions).toEqual({ contents: 'read' });
		expect(runsIn('stickerdaniel/saas-starter')).toBe(true);
		expect(runsIn('someone/saas-starter')).toBe(false);
	});

	it('only shows the release on a pull request', () => {
		const dryRun = (contexts: ReturnType<typeof event>) => interpolate(inputs['dry-run'], contexts);
		expect(dryRun(event('pull_request'))).toBe(true);
		expect(dryRun(event('push'))).toBe(false);
		expect(dryRun(event('workflow_dispatch'))).toBe(false);
		expect(dryRun(event('workflow_dispatch', undefined, true))).toBe(true);
	});

	it('proposes the tag, changelog and fragments that the publisher releases', () => {
		const notes = Object.values(workflow(publisher).jobs)
			.flatMap((each) => each.steps ?? [])
			.find((step) => step.id === 'notes');
		expect(notes?.with?.['release-tag']).toMatch(/@\$\{\{[^}]+\}\}$/u);
		expect(String(notes?.with?.['release-tag']).split('${{')[0]).toBe(inputs['tag-prefix']);
		expect(inputs.changelog).toBe(notes?.with?.changelog);
		expect(inputs['fragment-directory']).toBe(notes?.with?.['fragment-directory']);
	});

	it('runs on main and on a pull request for each file of the release', () => {
		const paths = [
			`${inputs['fragment-directory']}/**`,
			inputs.changelog,
			`${caller.directory}/package.json`,
			`.github/workflows/${file}`
		];
		expect(on.push).toEqual({ branches: ['main'], paths });
		expect(on.pull_request).toEqual({ paths });
	});

	it('writes the version to its manifest and the lockfile, and to no other package', () => {
		const checkout = mkdtempSync(path.join(tmpdir(), 'release-pr-'));
		onTestFinished(() => rmSync(checkout, { recursive: true }));
		const manifests = readdirSync(path.join(ROOT, 'packages'))
			.map((name) => `packages/${name}/package.json`)
			.filter((name) => existsSync(path.join(ROOT, name)));
		const files = ['package.json', 'bun.lock', ...manifests];
		for (const name of files) {
			mkdirSync(path.dirname(path.join(checkout, name)), { recursive: true });
			cpSync(path.join(ROOT, name), path.join(checkout, name));
		}
		const prepare = () =>
			spawnSync('bash', ['-euo', 'pipefail', '-c', inputs.prepare!], {
				cwd: checkout,
				encoding: 'utf8',
				env: { ...process.env, VERSION: '98.76.54' }
			});
		const written = prepare();
		expect(written.status, written.stderr).toBe(0);
		const read = (root: string, name: string) => readFileSync(path.join(root, name), 'utf8');
		const changed = files.filter((name) => read(checkout, name) !== read(ROOT, name));
		expect(changed.toSorted()).toEqual(releaseFiles.toSorted());
		const manifest = `${caller.directory}/package.json`;
		const { version } = JSON.parse(read(ROOT, manifest)) as { version: string };
		for (const name of changed) {
			const entry = (value: string) =>
				new RegExp(`("name": "${caller.package}",\\s+"version": ")${value}"`, 'u');
			expect(read(checkout, name), name).toBe(
				read(ROOT, name).replace(
					entry(version.replaceAll('.', '\\.')),
					(_match, head: string) => `${head}98.76.54"`
				)
			);
		}

		cpSync(path.join(checkout, 'package.json'), path.join(checkout, 'bun.lock'));
		expect(prepare().status, 'a lockfile without the package stops the release').not.toBe(0);
	});
});

it('keeps one release branch per package', () => {
	const branches = callers.map(({ releasePr }) => {
		const [job] = Object.values(workflow(releasePr).jobs);
		return job!.with!.branch;
	});
	expect(new Set(branches).size).toBe(callers.length);
	for (const branch of branches) expect(branch).toMatch(/^release\/[a-z-]+$/u);
});
