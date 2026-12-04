import { describe, expect, it } from 'vitest';
import { flatSpecifiers } from './flat-specifiers.ts';

const FLAT_OF = new Map([
	['apps/web/src/lib/a', 'src/lib/a.ts'],
	['apps/web/scripts/b', 'scripts/b.ts']
]);

describe('flatSpecifiers', () => {
	it('points each relative specifier at the flat path of the file it reaches', () => {
		const text =
			"import { a } from '../src/lib/a';\nimport b from './b.ts';\nconst c = import('./b.ts');\n";
		expect(flatSpecifiers(text, 'apps/web/scripts/x.ts', 'scripts/x.ts', FLAT_OF)).toBe(
			"import { a } from '../src/lib/a';\nimport b from './b.ts';\nconst c = import('./b.ts');\n"
		);
		expect(flatSpecifiers(text, 'apps/web/scripts/x.ts', 'scripts/deep/x.ts', FLAT_OF)).toBe(
			"import { a } from '../../src/lib/a';\nimport b from '../b.ts';\nconst c = import('../b.ts');\n"
		);
	});

	it('keeps a specifier without an extension extensionless and leaves an unknown target alone', () => {
		const text = "import { b } from './b';\nimport { d } from './d';\nimport e from 'node:fs';\n";
		expect(flatSpecifiers(text, 'apps/web/scripts/x.ts', 'x.ts', FLAT_OF)).toBe(
			"import { b } from './scripts/b';\nimport { d } from './d';\nimport e from 'node:fs';\n"
		);
	});
});
