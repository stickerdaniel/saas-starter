// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { workerEnv } from './worker-env.cloudflare';

const worker = vi.hoisted(() => ({
	env: {
		CF_VERSION_METADATA: {
			id: '04baee83-ecf6-417c-8321-dba0c043c08f',
			tag: '',
			timestamp: '2026-12-05T17:10:36.768Z'
		}
	}
}));

vi.mock('cloudflare:workers', () => worker);

it('reads the bindings of the running Worker', async () => {
	expect(await workerEnv()).toEqual(worker.env);
});
