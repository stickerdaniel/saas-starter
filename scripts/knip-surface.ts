import { posix } from 'node:path';

export interface KnipSection {
	readonly entry?: string | readonly string[];
	readonly includeEntryExports?: boolean;
}

export interface ExportsManifest {
	readonly exports?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
}

/** The exported files of `manifest` that an entry glob of `section` names. */
export function entryExports(
	manifest: ExportsManifest,
	section: KnipSection | undefined
): string[] {
	const surface = Object.values(manifest.exports ?? {})
		.flatMap((target) => (typeof target === 'string' ? [target] : Object.values(target)))
		.map((file) => posix.normalize(file));
	const globs = [section?.entry ?? []].flat().filter((glob) => !glob.startsWith('!'));
	return surface.filter((file) => globs.some((glob) => posix.matchesGlob(file, glob)));
}
