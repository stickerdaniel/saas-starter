export const FLAT_LIVE_SOURCE = `import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { BASE_TABLE } from '../.agents/skills/upstream-sync/layout/v3';

const EXTENSION = /\\.[^./]+$/;
const placeOf = (flat: string) => BASE_TABLE.place(flat)?.to ?? flat;

export function flatLiveSource(root: string, flat: string, flatFiles: readonly string[]): string {
	const at = placeOf(flat);
	const flatOf = new Map(flatFiles.map((file) => [placeOf(file).replace(EXTENSION, ''), file]));
	return readFileSync(join(root, at), 'utf-8').replace(
		/(from |import\\()'(\\.\\.?\\/[^']+)'/g,
		(whole, lead: string, specifier: string) => {
			const target = posix.normalize(posix.join(posix.dirname(at), specifier));
			const file = flatOf.get(target.replace(EXTENSION, ''));
			if (file === undefined) return whole;
			const relative = posix.relative(posix.dirname(flat), file);
			const next = EXTENSION.test(specifier) ? relative : relative.replace(EXTENSION, '');
			return \`\${lead}'\${next.startsWith('.') ? next : \`./\${next}\`}'\`;
		}
	);
}
`;
