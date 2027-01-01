import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const BACKEND = path.resolve(import.meta.dirname, '..');

function filesOf(config: string): string[] {
	const file = path.join(BACKEND, config);
	const { config: json } = ts.readConfigFile(file, ts.sys.readFile);
	return ts
		.parseJsonConfigFileContent(json, ts.sys, path.dirname(file), undefined, file)
		.fileNames.map((name) => path.relative(BACKEND, name).replaceAll(path.sep, '/'));
}

const isTest = (file: string) => file.endsWith('.test.ts');

it('pushes despite a type error in a test, and checks the tests with check:convex', () => {
	const pushed = filesOf('convex/tsconfig.json');
	const checked = filesOf('tsconfig.convex.json');

	expect(pushed).toContain('convex/schema.ts');
	expect(pushed.filter(isTest)).toEqual([]);
	expect(checked.filter(isTest)).not.toEqual([]);
	expect(pushed.filter((file) => !checked.includes(file))).toEqual([]);
});
