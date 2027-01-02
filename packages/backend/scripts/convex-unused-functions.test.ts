import { describe, expect, it } from 'vitest';
import { type SpecName, unusedFunctions } from './convex-unused-functions';

const notes: SpecName[] = [
	{ group: 'notes', name: 'list', visibility: 'public' },
	{ group: 'notes', name: 'remove', visibility: 'internal' }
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

	it.each([
		['const callbacks = internal.notes;', ['notes:list']],
		['const callbacks = (internal as any).notes;', ['notes:list']],
		['const { ...callbacks } = internal.notes;', ['notes:list']],
		['const calls = api.notes;', ['notes:remove']],
		['const modules = [api.notes, internal.notes];', []]
	])('count the functions a handed over module can reach: %s', (source, unused) => {
		expect(unusedFunctions(notes, [{ file: 'src/lib/notes.ts', source }])).toEqual(unused);
	});

	it('count only the named functions of a module taken apart', () => {
		expect(
			unusedFunctions(
				[...notes, { group: 'notes/tags', name: 'add', visibility: 'internal' }],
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
