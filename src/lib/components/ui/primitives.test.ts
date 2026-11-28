import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	missingPrimitiveCandidates,
	primitivesDirectory,
	scanStylesheet
} from './test-fixtures/tailwind-scan';

const fixtures: string[] = [];
afterEach(() => {
	for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true });
});

describe('the primitives stylesheet', () => {
	it('adds every class of the primitives to an app whose sources hold none of them', async () => {
		const app = mkdtempSync(join(realpathSync(tmpdir()), 'ui-primitives-'));
		fixtures.push(app);
		mkdirSync(join(app, 'src'));
		writeFileSync(join(app, 'src/page.svelte'), '<p class="underline">Page</p>\n');
		const entry = join(app, 'src/app.css');
		writeFileSync(entry, `@import '${join(import.meta.dirname, 'primitives.css')}';\n`);

		const scan = await scanStylesheet(entry);

		expect(scan.files).toContain(join(import.meta.dirname, 'card/card.svelte'));
		expect([...scan.files].filter((file) => !file.startsWith(`${primitivesDirectory}/`))).toEqual(
			[]
		);
		expect(missingPrimitiveCandidates(scan)).toEqual([]);
	});
});
