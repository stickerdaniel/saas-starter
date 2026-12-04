import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import config from '../knip.config.ts';
import { entryExports, type KnipSection } from './knip-surface.ts';

const ROOT = join(import.meta.dirname, '..');
const workspaces: Readonly<Record<string, KnipSection>> = config.workspaces;
const PACKAGES = [
	'packages/ui',
	'packages/product-config',
	'packages/tooling',
	'packages/eslint-plugin'
];

it.each(PACKAGES)('reads the exports map of %s as its public surface', (workspace) => {
	const section = workspaces[workspace];
	const manifest = JSON.parse(readFileSync(join(ROOT, workspace, 'package.json'), 'utf8'));

	expect(section?.includeEntryExports).toBe(true);
	expect(entryExports(manifest, section)).toEqual([]);
});
