import { spawnSync } from 'child_process';
import { existsSync, realpathSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { sanitizedGitEnv } from '../../packages/tooling/src/git-context';
import { CONFIG } from './config';
import { fail } from './report';

/** Repo root, from this script's own location. Correct under worktrees and nesting. */
// fileURLToPath, not Bun's import.meta.dir: the latter is undefined under vitest,
// which imports this module for scripts/static-checks.test.ts.
export const REPO_ROOT = realpathSync(
	path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
);

/**
 * Directories a directory expansion never descends into, split the way .gitignore splits
 * them: `/build`, `/dist` and `/.svelte-kit` are anchored there and a tracked
 * `src/build/generator.ts` is an ordinary source file, while `node_modules`, `.git` and
 * `.convex` are ignored at any depth. One flat segment list would drop the former, and a
 * substring comparison would read `src/redist/` as `dist/`.
 */
const NEVER_WALK_ANYWHERE = new Set(['node_modules', '.git', '.convex']);
const NEVER_WALK_AT_ROOT = new Set(['.svelte-kit', 'build', 'dist']);

export function isNeverWalked(file: string): boolean {
	const segments = file.split('/');
	return (
		segments.some((segment) => NEVER_WALK_ANYWHERE.has(segment)) ||
		NEVER_WALK_AT_ROOT.has(segments[0]!)
	);
}

const PATH_BIDI = new Set([
	0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069
]);

function unsafePathCodepoint(code: number): boolean {
	return (
		code <= 0x1f ||
		code === 0x7f ||
		(code >= 0x80 && code <= 0x9f) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0xfeff ||
		code === 0xfffd ||
		PATH_BIDI.has(code)
	);
}

export function formatPathForDiagnostic(file: string): string {
	let escaped = '';
	for (let index = 0; index < file.length; index++) {
		const code = file.charCodeAt(index);
		escaped += unsafePathCodepoint(code)
			? `\\u${code.toString(16).padStart(4, '0').toUpperCase()}`
			: file[index];
	}
	return JSON.stringify(escaped);
}

export function unsafePathCodepoints(file: string): string[] {
	const found: string[] = [];
	for (let index = 0; index < file.length; index++) {
		const code = file.charCodeAt(index);
		if (unsafePathCodepoint(code)) {
			found.push(`U+${code.toString(16).padStart(4, '0').toUpperCase()}`);
		}
	}
	return found;
}

export function assertSafePaths(files: string[]): void {
	for (const file of files) {
		const [codepoint] = unsafePathCodepoints(file);
		if (codepoint) {
			fail(`Unsafe ${codepoint} in repository path ${formatPathForDiagnostic(file)}.`);
		}
	}
}

export function decodeUtf8(bytes: Uint8Array, error: string): string {
	try {
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		fail(error);
	}
}

export function repositoryPaths(): string[] {
	const result = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
		cwd: REPO_ROOT,
		env: sanitizedGitEnv()
	});
	if (result.status !== 0) fail('Failed to list repository paths.');
	return decodeUtf8(result.stdout, 'Repository contains a path whose bytes are not valid UTF-8.')
		.split('\0')
		.filter(Boolean);
}

export function existingRepositoryPaths(files: string[]): string[] {
	return files.filter((file) => existsSync(path.join(REPO_ROOT, file)));
}

/** A path that vanished between two syscalls, the only traversal race to absorb. */
export function isMissingPathError(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

export function toPosix(p: string): string {
	return p.split(path.sep).join('/');
}

export function isIgnoredPath(file: string): boolean {
	return CONFIG.ignorePaths.some((prefix) => file.startsWith(prefix));
}
