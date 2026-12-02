import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FLAT_TREE, inPathSets, type Tree } from '../../../../scripts/path-sets';
import { BASE_TABLE, WORKSPACES } from '../layout/v3';
import { UPSTREAM_CONTEXT, UPSTREAM_REPOSITORY } from './layout-mapper';

const CHECKOUT = join(import.meta.dirname, '../../../..');

const upstream =
	process.env[UPSTREAM_CONTEXT] === '1' || process.env.GITHUB_REPOSITORY === UPSTREAM_REPOSITORY;

describe.skipIf(!upstream)('the consumers of the version 3 table in the starter', () => {
	it('classifies every tracked file in the tests set the same before and after the table places it', () => {
		const workspaceTree: Tree = {
			layout: 'workspace',
			workspaces: Object.values(WORKSPACES).map(({ root }) => root)
		};
		const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: CHECKOUT, encoding: 'utf8' })
			.split('\0')
			.filter(Boolean);
		const differences = tracked.flatMap((path) => {
			const to = BASE_TABLE.place(path)?.to;
			if (!to) return [];
			const before = inPathSets(FLAT_TREE, path, ['tests']);
			return before === inPathSets(workspaceTree, to, ['tests'])
				? []
				: [`${path} -> ${to}: ${before}`];
		});

		expect(differences).toEqual([
			'scripts/__fixtures__/static-checks/workspace-layout.ts -> scripts/workspace-check-layout.ts: true'
		]);
	});
});
