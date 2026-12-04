import { describe, expect, it } from 'vitest';
import { inventoryViolations } from './inventory-violations.ts';

describe('inventoryViolations', () => {
	it('accepts the same entries in another order', () => {
		expect(
			inventoryViolations({ query: ['a', 'b'], table: ['t'] }, { table: ['t'], query: ['b', 'a'] })
		).toEqual([]);
	});

	it('names a missing entry, an extra entry and a kind only one side has', () => {
		expect(
			inventoryViolations({ query: ['a', 'b'], action: ['x'] }, { query: ['a', 'c'], table: ['t'] })
		).toEqual(['missing query\tb', 'extra query\tc', 'missing action\tx', 'extra table\tt']);
	});
});
