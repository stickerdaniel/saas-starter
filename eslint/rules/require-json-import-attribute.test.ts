import { RuleTester } from 'eslint';
import { parser as tsParser } from 'typescript-eslint';
import { afterAll, describe, it } from 'vitest';
import rule from './require-json-import-attribute.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.afterAll = afterAll;

const tester = new RuleTester({
	languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' }
});

const errors = [{ messageId: 'missingAttribute' }];

tester.run('require-json-import-attribute', rule, {
	valid: [
		`import en from './en.json' with { type: 'json' };`,
		`export { default } from './en.json' with { type: 'json' };`,
		`const en = await import('./en.json', { with: { type: 'json' } });`,
		`import type en from './en.json';`,
		`export type { default } from './en.json';`,
		`import url from './de.json?url';`,
		`import { parse } from './json';`,
		`const en = await import(file);`
	],
	invalid: [
		{
			code: `import en from './en.json';`,
			output: `import en from './en.json' with { type: 'json' };`,
			errors
		},
		{
			code: `export { default } from './en.json';`,
			output: `export { default } from './en.json' with { type: 'json' };`,
			errors
		},
		{
			code: `export * from './en.json';`,
			output: `export * from './en.json' with { type: 'json' };`,
			errors
		},
		{
			code: `const en = await import('./en.json');`,
			output: `const en = await import('./en.json', { with: { type: 'json' } });`,
			errors
		}
	]
});
