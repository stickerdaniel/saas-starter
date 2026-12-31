// @vitest-environment node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';

/** The projects whose tests a run of one spec from `serialSpecs` starts. */
function startedProjects(env: Record<string, string>): string[] {
	const listed = spawnSync(
		'bun',
		['run', 'test:e2e', 'oauth-registration-limit', '--list', '--reporter=list'],
		{
			cwd: path.resolve(import.meta.dirname, '..'),
			encoding: 'utf8',
			env: { ...process.env, CI: '', E2E_LANE: '', E2E_OVERRIDE_SITE_URL: '', ...env }
		}
	);
	expect(listed.status, listed.stderr).toBe(0);
	const projects = [...listed.stdout.matchAll(/^\s+\[([a-z-]+)\] ›/gm)].map(([, name]) => name!);
	return [...new Set(projects)].sort();
}

it('starts only the named spec where one worker orders the projects', () => {
	expect(startedProjects({})).toEqual(['chromium-serial']);
}, 60_000);

it('starts every writing project first where several workers share the backend', () => {
	expect(startedProjects({ CI: 'true', PUBLIC_SITE_URL: 'https://preview.example.com' })).toEqual([
		'chromium',
		'chromium-admin',
		'chromium-serial',
		'chromium-signout'
	]);
}, 60_000);
