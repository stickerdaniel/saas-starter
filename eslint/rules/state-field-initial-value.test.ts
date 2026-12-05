import { Linter } from 'eslint';
import svelteParser from 'svelte-eslint-parser';
import { parser } from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import rule from './state-field-initial-value.js';

function reportedFields(code: string, filename = 'example.svelte.ts') {
	return new Linter()
		.verify(
			code,
			[
				{
					files: ['**/*.svelte.ts'],
					languageOptions: { parser }
				},
				{
					files: ['**/*.svelte'],
					languageOptions: { parser: svelteParser, parserOptions: { parser } }
				},
				{
					files: ['**/*.svelte.ts', '**/*.svelte'],
					plugins: { local: { rules: { 'state-field-initial-value': rule } } },
					rules: { 'local/state-field-initial-value': 'error' }
				}
			],
			{ filename }
		)
		.map(({ line, message }) => ({
			line,
			field: /^Create `([^`]+)`/.exec(message)?.[1],
			rune: /= (\$state(?:\.raw)?)\(value\)/.exec(message)?.[1]
		}));
}

describe('state-field-initial-value', () => {
	it('reports constructor writes to $state and $state.raw fields', () => {
		expect(
			reportedFields(`export class Thread {
	#id = $state<string | null>(null);
	items = $state.raw<string[]>([]);
	constructor(id: string, items: string[]) {
		this.#id = id;
		if (items.length > 0) {
			this.items = items;
		}
	}
}`)
		).toEqual([
			{ line: 5, field: '#id', rune: '$state' },
			{ line: 7, field: 'items', rune: '$state.raw' }
		]);
	});

	it('reports a write through a string key', () => {
		expect(
			reportedFields(`export class Thread {
	'id' = $state('');
	constructor(id: string) {
		this['id'] = id;
	}
}`)
		).toEqual([{ line: 4, field: 'id', rune: '$state' }]);
	});

	it('accepts a field created with its value in the constructor', () => {
		expect(
			reportedFields(`export class Thread {
	#id: string | null;
	constructor(id: string) {
		this.#id = $state(id);
	}
}`)
		).toEqual([]);
	});

	it('accepts writes that run after construction', () => {
		expect(
			reportedFields(`export class Thread {
	#id = $state<string | null>(null);
	constructor(load: Promise<string>) {
		load.then((id) => {
			this.#id = id;
		});
	}
	assign(id: string) {
		this.#id = id;
	}
}`)
		).toEqual([]);
	});

	it('accepts constructor writes to fields without a $state initializer', () => {
		expect(
			reportedFields(`export class Thread {
	#id: string | null = null;
	constructor(id: string) {
		this.#id = id;
	}
}`)
		).toEqual([]);
	});

	it('reports the same write in a component script', () => {
		expect(
			reportedFields(
				`<script lang="ts">
	class Toggle {
		open = $state(false);
		constructor(open: boolean) {
			this.open = open;
		}
	}
</script>`,
				'Toggle.svelte'
			)
		).toEqual([{ line: 5, field: 'open', rune: '$state' }]);
	});
});
