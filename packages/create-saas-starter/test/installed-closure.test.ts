import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { installedClosure } from '../scripts/installed-closure.ts';

function writePackage(directory: string, manifest: Record<string, unknown>): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest));
}

describe('installedClosure', () => {
	it('finds a declared package beside the linked package that declares it', () => {
		const parent = mkdtempSync(path.join(tmpdir(), 'create-saas-starter-closure-'));
		try {
			const store = path.join(parent, 'store', 'node_modules');
			const physicalA = path.join(store, 'a');
			const physicalB = path.join(store, 'b');
			writePackage(physicalA, {
				name: 'a',
				version: '1.0.0',
				dependencies: { b: '1.0.0', c: '1.0.0' }
			});
			writePackage(physicalB, { name: 'b', version: '1.0.0' });
			const from = path.join(parent, 'consumer');
			mkdirSync(path.join(from, 'node_modules'), { recursive: true });
			symlinkSync(physicalA, path.join(from, 'node_modules', 'a'), 'junction');

			expect(installedClosure(from, ['a'])).toEqual(
				new Map([
					['a', realpathSync(physicalA)],
					['b', realpathSync(physicalB)]
				])
			);
			expect(() => installedClosure(from, ['c'])).toThrow('not installed: c');
		} finally {
			rmSync(parent, { recursive: true });
		}
	});
});
