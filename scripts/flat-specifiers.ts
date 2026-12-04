import { posix } from 'node:path';

const EXTENSION = /\.[^./]+$/;

/**
 * The source of the flat file `flat`, read at its tree place `at`, with each relative specifier
 * that reaches a flat file pointed back at that file's flat path. `flatOf` maps a tree path
 * without its extension to the flat file placed there.
 */
export function flatSpecifiers(
	text: string,
	at: string,
	flat: string,
	flatOf: ReadonlyMap<string, string>
): string {
	return text.replace(
		/(from |import\()'(\.\.?\/[^']+)'/g,
		(whole, lead: string, specifier: string) => {
			const target = posix.normalize(posix.join(posix.dirname(at), specifier));
			const file = flatOf.get(target.replace(EXTENSION, ''));
			if (file === undefined) return whole;
			const relative = posix.relative(posix.dirname(flat), file);
			const next = EXTENSION.test(specifier) ? relative : relative.replace(EXTENSION, '');
			return `${lead}'${next.startsWith('.') ? next : `./${next}`}'`;
		}
	);
}
