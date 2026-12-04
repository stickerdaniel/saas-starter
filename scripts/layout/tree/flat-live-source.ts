export const FLAT_LIVE_SOURCE = `import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_TABLE } from '../.agents/skills/upstream-sync/layout/v3';
import { flatSpecifiers } from './flat-specifiers';

const EXTENSION = /\\.[^./]+$/;
const placeOf = (flat: string) => BASE_TABLE.place(flat)?.to ?? flat;

/** The tree source of the flat file \`flat\` with its relative specifiers pointed at flat paths. */
export function flatLiveSource(root: string, flat: string, flatFiles: readonly string[]): string {
	const at = placeOf(flat);
	const flatOf = new Map(flatFiles.map((file) => [placeOf(file).replace(EXTENSION, ''), file]));
	return flatSpecifiers(readFileSync(join(root, at), 'utf-8'), at, flat, flatOf);
}
`;
