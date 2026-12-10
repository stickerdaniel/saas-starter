import { describe, expect, it } from 'vitest';

import { codePatternViolations } from './banned-patterns';

const LOCATION = 'apps/web/src/lib/example.ts:7';

describe('banned source patterns', () => {
	it.each([
		{
			reason: 'deprecated token',
			banned: '<div class="flex-shrink-0">',
			clean: '<div class="shrink-0">'
		},
		{
			reason: 'bare animate-spin',
			banned: '<Loader class="animate-spin" />',
			clean: '<Loader class="motion-safe:animate-spin" />'
		},
		{
			reason: 'static @sentry/sveltekit import',
			banned: "import * as Sentry from '@sentry/sveltekit';",
			clean: "import type { Scope } from '@sentry/sveltekit';"
		},
		{
			reason: 'execSync',
			banned: "const out = execSync('git status');",
			clean: "const out = spawnSync('git', ['status']);"
		},
		{
			reason: 'ungated Tolgee apiKey',
			banned: 'apiKey: import.meta.env.VITE_TOLGEE_API_KEY,',
			clean: 'apiKey: import.meta.env.DEV ? import.meta.env.VITE_TOLGEE_API_KEY : undefined,'
		}
	])('reports $reason and passes its allowed form', ({ reason, banned, clean }) => {
		const violations = codePatternViolations(LOCATION, `\t${banned}`);
		expect(violations).toHaveLength(1);
		expect(violations[0]?.startsWith(`${LOCATION}: ${reason}`)).toBe(true);
		expect(violations[0]?.endsWith(`: ${banned}`)).toBe(true);

		expect(codePatternViolations(LOCATION, `\t${clean}`)).toEqual([]);
	});
});
