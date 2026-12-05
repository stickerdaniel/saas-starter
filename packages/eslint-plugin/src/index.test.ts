import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import plugin from './index.js';

const repository =
	'https://github.com/stickerdaniel/saas-starter/blob/main/packages/eslint-plugin/';

describe('eslint-plugin-saas-starter', () => {
	it.each(Object.entries(plugin.rules))('links %s to its own source file', (name, rule) => {
		const path = `src/rules/${name}.js`;
		expect(rule.meta?.docs?.url).toBe(`${repository}${path}`);
		expect(existsSync(fileURLToPath(new URL(`../${path}`, import.meta.url)))).toBe(true);
	});
});
