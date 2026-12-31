import 'varlock/auto-load';
import { resetRedactionMap } from 'varlock/env';
import { localTestSecret } from '@repo/backend/scripts/local-convex-env.ts';

const NAME = 'AUTH_E2E_TEST_SECRET';

/**
 * Sets `AUTH_E2E_TEST_SECRET` for this process of the local test stack and its children. A value
 * from the shell or `.env.test` stays. Varlock redacts the values of its graph, and its Vite
 * plugin resets `process.env` to the inherited graph, so the generated value goes in there too.
 */
export function provideLocalTestSecret(projectDir = process.cwd()): void {
	if (process.env[NAME]) return;
	const value = localTestSecret(projectDir);
	const loaded: Parameters<typeof resetRedactionMap>[0] = JSON.parse(process.env.__VARLOCK_ENV!);
	const graph = {
		...loaded,
		config: { ...loaded.config, [NAME]: { ...loaded.config[NAME], value, isSensitive: true } },
		overrideKeys: [...(loaded.overrideKeys ?? []), NAME]
	};
	process.env[NAME] = value;
	process.env.__VARLOCK_ENV = JSON.stringify(graph);
	resetRedactionMap(graph);
}
