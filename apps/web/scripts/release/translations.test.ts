// @vitest-environment node
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commandHarness } from './__fixtures__/execution';
import { WEB_ROOT } from './target';
import { translationEntry } from './translations';

const TOLGEE_KEY = 'tolgee-key-sentinel';

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('translation entry', () => {
	it('runs the installed Tolgee CLI of apps/web in the working directory it inherits', async () => {
		const h = commandHarness({ TOLGEE_API_KEY: TOLGEE_KEY });
		await translationEntry(['--preview'], h.execution);
		const requests = h.spawn.mock.calls.map(([request]) => request);
		const tolgee = path.join(WEB_ROOT, 'node_modules/.bin/tolgee');
		expect(requests.map((request) => [request.command, ...request.args])).toEqual([
			[tolgee, 'tag', '--filter-extracted', '--tag', 'preview'],
			[tolgee, 'pull']
		]);
		expect(() => accessSync(tolgee, constants.X_OK)).not.toThrow();
		for (const request of requests) {
			expect(request.cwd).toBeUndefined();
			expect(request.env.TOLGEE_API_KEY).toBe(TOLGEE_KEY);
		}
	});
});
