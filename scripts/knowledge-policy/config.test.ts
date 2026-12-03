import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { authoredLegalTemplates } from '../../knowledge-policy.config';

const checkout = fileURLToPath(new URL('../..', import.meta.url));

it('excludes legal templates that the checkout tracks', () => {
	const tracked = spawnSync('git', ['ls-files', '-z'], {
		cwd: checkout,
		encoding: 'utf8'
	}).stdout.split('\0');
	expect(tracked.filter((path) => authoredLegalTemplates(path))).not.toEqual([]);
});
