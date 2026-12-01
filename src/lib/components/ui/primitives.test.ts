import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	excludedSources,
	missingPrimitiveCandidates,
	primitivesDirectory,
	scanStylesheet,
	testSourcesIn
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

	it('scans no file of the tests set when compiled alone', async () => {
		expect(
			testSourcesIn(await scanStylesheet(join(import.meta.dirname, 'primitives.css')))
		).toEqual([]);
	});

	it('excludes a file outside the tests set only when the CSS stays byte-equal', async () => {
		const { reproducesCssWithoutExclusions, cssEqual, changeCss } = await excludedSources(
			join(import.meta.dirname, 'primitives.css')
		);

		expect(reproducesCssWithoutExclusions).toBe(true);
		expect({ cssEqual, changeCss }).toEqual({ cssEqual: true, changeCss: [] });
	});
});
