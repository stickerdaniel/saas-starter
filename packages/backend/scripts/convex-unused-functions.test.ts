import { describe, expect, it } from 'vitest';
import { unusedFunctions } from './convex-unused-functions';

const notes = [
	{ group: 'notes', name: 'list' },
	{ group: 'notes', name: 'remove' }
];

describe('unused Convex functions', () => {
	it('count a reference through the Confect refs', () => {
		expect(
			unusedFunctions(notes, [
				{
					file: 'src/lib/confect/notes.ts',
					source: [
						"import refs from './_generated/refs';",
						'yield* scheduler.runAfter(0, refs.internal.notes.remove, {});',
						'yield* runQuery(refs.public.notes.list, {});'
					].join('\n')
				}
			])
		).toEqual([]);
	});

	it('count a module handed over as a whole', () => {
		expect(
			unusedFunctions(notes, [
				{ file: 'src/lib/confect/authServer.ts', source: 'const callbacks = internal.notes;' }
			])
		).toEqual([]);
	});

	it('count only the named functions of a module taken apart', () => {
		expect(
			unusedFunctions(
				[...notes, { group: 'notes/tags', name: 'add' }],
				[
					{
						file: 'src/lib/notes.ts',
						source: [
							'const { remove: drop } = api.notes;',
							'const { tags } = internal.notes;',
							'const { rest } = api.notesArchive;'
						].join('\n')
					}
				]
			)
		).toEqual(['notes:list']);
	});

	it('count every function when a rest element takes a module apart', () => {
		expect(
			unusedFunctions(notes, [
				{ file: 'src/lib/notes.ts', source: 'const { list, ...others } = api.notes;' }
			])
		).toEqual([]);
	});

	it('ignore the generated declarations, tests and e2e specs', () => {
		expect(
			unusedFunctions(notes, [
				{
					file: 'src/lib/convex/_generated/api.d.ts',
					source: 'declare const fullApi: { notes: typeof api.notes.list };'
				},
				{
					file: 'src/lib/confect/_generated/registeredFunctions/notes.ts',
					source: 'export const remove = registeredFunctions.remove;'
				},
				{
					file: 'src/lib/confect/_generated/refs.ts',
					source: "import refs from './refs';\nrefs.public.notes.list;"
				},
				{ file: 'src/lib/confect/notes.test.ts', source: 't.query(api.notes.list, {});' },
				{ file: 'apps/web/e2e/notes.spec.ts', source: 'client.mutation(api.notes.remove, {});' }
			])
		).toEqual(['notes:list', 'notes:remove']);
	});
});
