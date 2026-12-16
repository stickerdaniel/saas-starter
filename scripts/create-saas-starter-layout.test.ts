import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
	ALLOWED_EDGES,
	BASE_TABLE,
	WORKSPACES,
	type StarterWorkspace
} from '../.agents/skills/upstream-sync/layout/v3';
import {
	ARCHIVE_CONTRACTS,
	validateTemplateArchive
} from '../packages/create-saas-starter/src/archive.js';
import {
	changedEntries,
	tarGz,
	validTemplateEntries,
	WORKSPACE_MEMBERS,
	workspaceManifest,
	workspaceTemplateEntries
} from '../packages/create-saas-starter/test/archive-fixture.js';
import { removeMaintainerCliScripts, SETUP_LAYOUTS } from './template-setup';

const REVISION = 'a'.repeat(40);

const VERSION_3_INPUTS = [
	'src/app.html',
	'static/manifest.webmanifest',
	'convex.json',
	'src/lib/convex/_generated/api.d.ts'
];

const starterWorkspaces = Object.keys(WORKSPACES) as StarterWorkspace[];

const place = (path: string) =>
	path === SETUP_LAYOUTS[2].files.worker
		? SETUP_LAYOUTS[4].files.worker
		: BASE_TABLE.place(path)?.to;

function tableArchive(omit?: string) {
	const flat = [
		...validTemplateEntries(),
		...VERSION_3_INPUTS.map((path) => ({ path: `root/${path}`, data: `fixture ${path}\n` }))
	];
	const moved = flat.flatMap((entry) => {
		const path = entry.path.slice('root/'.length);
		const to = place(path);
		if (to === null) return [];
		if (path === 'package.json') return [{ ...entry, data: workspaceManifest({}) }];
		return [{ ...entry, path: `root/${to ?? path}` }];
	});
	const manifests = starterWorkspaces.flatMap((workspace) => {
		const { root, name } = WORKSPACES[workspace];
		if (name === null || root === omit) return [];
		const dependencies = Object.fromEntries(
			ALLOWED_EDGES[workspace].map((target) => [WORKSPACES[target].name, 'workspace:*'])
		);
		return [{ path: `root/${root}package.json`, data: JSON.stringify({ name, dependencies }) }];
	});
	return [...moved, ...manifests];
}

describe('the creator as a consumer of the version 3 table', () => {
	it('names each version 3 file where the table places its flat file, and version 4 the stack product config for wrangler.toml', () => {
		const flat = [...ARCHIVE_CONTRACTS[2].requiredFiles, ...VERSION_3_INPUTS];

		expect(flat.map((path) => BASE_TABLE.place(path)?.to)).toEqual([
			...ARCHIVE_CONTRACTS[3].requiredFiles
		]);
		expect(flat.map(place)).toEqual([...ARCHIVE_CONTRACTS[4].requiredFiles]);
	});

	it('validates the archive the table makes of the flat fixture, and version 2 refuses it', async () => {
		const validated = await validateTemplateArchive(tarGz(tableArchive()), REVISION);

		expect(validated.tree).toEqual({
			version: 4,
			workspaces: starterWorkspaces
				.flatMap((workspace) => (WORKSPACES[workspace].name ? [WORKSPACES[workspace].root] : []))
				.map((root) => root.slice(0, -1))
				.sort()
		});
		await expect(
			validateTemplateArchive(
				tarGz(
					changedEntries(tableArchive(), {
						'package.json': workspaceManifest({ templateSetupVersion: 2 })
					})
				),
				REVISION
			)
		).rejects.toThrow('for templateSetupVersion 2');
	});

	it('refuses the table archive without the UI workspace manifest', async () => {
		await expect(
			validateTemplateArchive(tarGz(tableArchive('packages/ui/')), REVISION)
		).rejects.toThrow('declares @repo/ui as workspace:* in apps/web/package.json');
	});

	it.each([
		'apps/*',
		'packages/*',
		'packages/create-saas-starter',
		'packages/create-saas-starter/*',
		'packages/create-saas-starter/sub'
	])('gives creator and setup one verdict on %s reaching the creator', async (pattern) => {
		const manifest = workspaceManifest({
			scripts: {
				setup: 'bun scripts/template-setup.ts',
				postinstall: 'bun run build',
				test: 'bun run test:unit'
			},
			workspaces: ['apps/*', 'packages/*', pattern]
		});
		const entries = changedEntries(workspaceTemplateEntries(), {
			'package.json': manifest,
			'packages/create-saas-starter/sub/package.json': JSON.stringify({ name: 'creator-sub' })
		});
		const creatorVerdict = await validateTemplateArchive(tarGz(entries), REVISION).then(
			() => 'admitted',
			() => 'refused'
		);
		let setupVerdict = 'admitted';
		try {
			removeMaintainerCliScripts(JSON.parse(manifest), SETUP_LAYOUTS[4]);
		} catch {
			setupVerdict = 'refused';
		}

		expect(creatorVerdict).toBe(setupVerdict);
	});

	it('gives the creator fixture the members, names and dependencies of the table', () => {
		expect(WORKSPACE_MEMBERS).toEqual(
			Object.fromEntries(
				starterWorkspaces.flatMap((workspace) => {
					const { root, name } = WORKSPACES[workspace];
					if (name === null) return [];
					const dependencies = ALLOWED_EDGES[workspace].map((target) => WORKSPACES[target].name);
					return [[root.slice(0, -1), { name, dependencies }]];
				})
			)
		);
	});
});

describe('the creator root tests', () => {
	it('include every file outside the creator package that imports from it', () => {
		const checkout = path.resolve(import.meta.dirname, '..');
		const { package: creatorPackage, rootTests } = SETUP_LAYOUTS[2].creator;
		const importers = execFileSync(
			'git',
			['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.ts'],
			{ cwd: checkout, encoding: 'utf8' }
		)
			.split('\0')
			.filter((file) => file && !file.startsWith(`${creatorPackage}/`))
			.filter((file) => existsSync(path.join(checkout, file)))
			.filter((file) =>
				ts
					.preProcessFile(readFileSync(path.join(checkout, file), 'utf8'), true, true)
					.importedFiles.some(
						({ fileName }) =>
							fileName.startsWith('.') &&
							path.posix.join(path.posix.dirname(file), fileName).startsWith(`${creatorPackage}/`)
					)
			);

		expect(importers.length).toBeGreaterThan(0);
		expect(rootTests).toEqual(expect.arrayContaining(importers));
	});
});
