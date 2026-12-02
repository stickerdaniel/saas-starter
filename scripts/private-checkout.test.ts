import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	createPrivateCheckout,
	linkDependencies,
	removePrivateCheckout,
	type PrivateCheckout
} from './__fixtures__/static-checks/private-checkout';
import { sanitizedGitEnv } from './git-context';

const TEMP_ROOT = realpathSync.native(tmpdir());
const POSIX = process.platform !== 'win32';
const ISOLATED_PACKAGES = [
	['@scope/pkg', '@scope+pkg@1.0.0'],
	['plain', 'plain@1.0.0']
] as const;

function git(cwd: string, args: string[]): string {
	const result = spawnSync(
		'git',
		['-c', 'user.name=Probe', '-c', 'user.email=probe@example.com', ...args],
		{
			cwd,
			env: sanitizedGitEnv(),
			encoding: 'utf8'
		}
	);
	if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
	return result.stdout;
}

function commitAll(repository: string, message: string): void {
	git(repository, ['add', '-A']);
	git(repository, ['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', message]);
}

function write(repository: string, relative: string, contents: string): void {
	mkdirSync(path.dirname(path.join(repository, relative)), { recursive: true });
	writeFileSync(path.join(repository, relative), contents);
}

/** `git ls-tree -r HEAD` as path to mode. */
function committedModes(repository: string): Map<string, string> {
	const modes = new Map<string, string>();
	for (const line of git(repository, ['ls-tree', '-r', '-z', 'HEAD']).split('\0')) {
		if (!line) continue;
		const [meta, file] = line.split('\t');
		modes.set(file!, meta!.split(' ')[0]!);
	}
	return modes;
}

function exists(file: string): boolean {
	try {
		lstatSync(file);
		return true;
	} catch {
		return false;
	}
}

/**
 * A committed source repository with installed-looking dependencies, then a mix of staged and
 * unstaged changes: an addition, a force-added ignored file, a deletion, a rename, a link
 * retarget, an executable bit, a directory replaced by a file staged and unstaged, an edited
 * file, and an untracked file. The directory name holds a literal percent escape, which a
 * file URL has to encode.
 */
function createSource(directory: string): string {
	const source = path.join(directory, 'source%41');
	mkdirSync(source);
	git(source, ['init', '--quiet', '--initial-branch=main']);
	write(source, '.gitignore', 'node_modules\nforced.txt\n');
	write(source, 'kept.txt', 'committed\n');
	write(source, 'removed.txt', 'removed\n');
	write(source, 'unstaged-keep.txt', 'deleted from the index only\n');
	write(source, 'old-name.txt', 'renamed\n');
	write(source, 'other.txt', 'other\n');
	write(source, 'tool.sh', '#!/bin/sh\n');
	write(source, 'folder/inner.txt', 'inner\n');
	write(source, 'blocked/inner.txt', 'blocked\n');
	if (POSIX) symlinkSync('kept.txt', path.join(source, 'link'));
	write(source, 'node_modules/fake-package/index.js', 'export default 1;\n');
	write(source, 'node_modules/.bin/fake', '#!/bin/sh\n');
	write(source, 'node_modules/$app/marker', 'source app\n');
	write(source, 'node_modules/.vite/marker', 'source cache\n');
	for (const [name, entry] of ISOLATED_PACKAGES) {
		const store = path.join('node_modules', '.bun', entry, 'node_modules', name);
		const link = path.join(source, 'node_modules', name);
		write(source, path.join(store, 'index.js'), `export default '${name}';\n`);
		mkdirSync(path.dirname(link), { recursive: true });
		symlinkSync(path.relative(path.dirname(link), path.join(source, store)), link, 'dir');
	}
	commitAll(source, 'Initial');

	write(source, 'added.txt', 'added\n');
	git(source, ['add', '--', 'added.txt']);
	write(source, 'forced.txt', 'forced\n');
	git(source, ['add', '--force', '--', 'forced.txt']);
	git(source, ['rm', '--quiet', '--', 'removed.txt']);
	git(source, ['mv', 'old-name.txt', 'new-name.txt']);
	git(source, ['rm', '--quiet', '-r', '--', 'folder']);
	write(source, 'folder', 'now a file\n');
	git(source, ['add', '--', 'folder']);
	if (POSIX) {
		rmSync(path.join(source, 'link'));
		symlinkSync('other.txt', path.join(source, 'link'));
		chmodSync(path.join(source, 'tool.sh'), 0o755);
		git(source, ['add', '--', 'link', 'tool.sh']);
	}
	write(source, 'kept.txt', 'edited on disk\n');
	write(source, 'untracked.txt', 'untracked\n');
	// Index membership wins over the disk: the file stays on disk but is no longer tracked.
	git(source, ['rm', '--quiet', '--cached', '--', 'unstaged-keep.txt']);
	// Working-tree bytes win over the index: staged once, then edited again.
	write(source, 'restaged.txt', 'staged\n');
	git(source, ['add', '--', 'restaged.txt']);
	write(source, 'restaged.txt', 'edited after staging\n');
	// Unstaged: the index still lists blocked/inner.txt, which no longer exists on disk.
	rmSync(path.join(source, 'blocked'), { recursive: true });
	write(source, 'blocked', 'untracked file\n');
	return source;
}

describe('private checkout', () => {
	let directory: string;
	let source: string;
	const allocated: PrivateCheckout[] = [];
	const allocate = (prefix: string): PrivateCheckout => {
		const checkout = createPrivateCheckout(prefix, source);
		allocated.push(checkout);
		return checkout;
	};

	beforeAll(() => {
		directory = mkdtempSync(path.join(TEMP_ROOT, 'private-checkout-test-'));
		source = createSource(directory);
	});

	afterAll(() => {
		for (const checkout of allocated) removePrivateCheckout(checkout);
		rmSync(directory, { recursive: true, force: true });
	});

	it('commits the source index with working-tree bytes and leaves untracked files out', () => {
		const { repository } = allocate('private-checkout-mirror-');
		const read = (file: string) => readFileSync(path.join(repository, file), 'utf8');

		expect(read('added.txt')).toBe('added\n');
		expect(read('forced.txt')).toBe('forced\n');
		expect(read('new-name.txt')).toBe('renamed\n');
		expect(read('folder')).toBe('now a file\n');
		expect(read('kept.txt')).toBe('edited on disk\n');
		expect(read('restaged.txt')).toBe('edited after staging\n');
		for (const gone of [
			'removed.txt',
			'old-name.txt',
			'untracked.txt',
			'blocked/inner.txt',
			'unstaged-keep.txt'
		]) {
			expect(exists(path.join(repository, gone)), gone).toBe(false);
		}
		expect(
			exists(path.join(repository, 'blocked')) &&
				statSync(path.join(repository, 'blocked')).isFile()
		).toBe(false);

		const committed = committedModes(repository);
		expect([...committed.keys()].sort()).toEqual(
			[
				'.gitignore',
				'added.txt',
				'folder',
				'forced.txt',
				'kept.txt',
				'new-name.txt',
				'other.txt',
				'restaged.txt',
				'tool.sh',
				...(POSIX ? ['link'] : [])
			].sort()
		);
		expect(git(repository, ['status', '--porcelain', '--untracked-files=no'])).toBe('');

		if (POSIX) {
			expect(readlinkSync(path.join(repository, 'link'))).toBe('other.txt');
			expect(statSync(path.join(repository, 'tool.sh')).mode & 0o111).not.toBe(0);
			expect(committed.get('link')).toBe('120000');
			expect(committed.get('tool.sh')).toBe('100755');
		}
	});

	it('mirrors the named source while the caller exports another repository and pathspec mode', () => {
		const third = path.join(directory, 'third');
		mkdirSync(third);
		git(third, ['init', '--quiet', '--initial-branch=main']);
		write(third, 'third.txt', 'third\n');
		commitAll(third, 'Third');
		const index = path.join(third, '.git', 'index');
		const before = readFileSync(index);

		const saved = {
			GIT_DIR: process.env.GIT_DIR,
			GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
			GIT_GLOB_PATHSPECS: process.env.GIT_GLOB_PATHSPECS
		};
		process.env.GIT_DIR = path.join(third, '.git');
		process.env.GIT_INDEX_FILE = index;
		// Git refuses a global glob mode next to the literal pathspecs the overlay stages with.
		process.env.GIT_GLOB_PATHSPECS = '1';
		let checkout: PrivateCheckout;
		try {
			checkout = allocate('private-checkout-env-');
		} finally {
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}

		const committed = [...committedModes(checkout.repository).keys()];
		expect(committed).toContain('added.txt');
		expect(committed).toContain('forced.txt');
		expect(committed).not.toContain('third.txt');
		expect(readFileSync(index).equals(before)).toBe(true);
	});

	it('links installed packages but keeps generated dependency output private', () => {
		const { repository } = allocate('private-checkout-modules-');
		const modules = path.join(repository, 'node_modules');
		const sourceModules = path.join(source, 'node_modules');

		expect(lstatSync(modules).isDirectory()).toBe(true);
		expect(realpathSync(path.join(modules, 'fake-package'))).toBe(
			realpathSync(path.join(sourceModules, 'fake-package'))
		);
		expect(realpathSync(path.join(modules, '.bin'))).toBe(
			realpathSync(path.join(sourceModules, '.bin'))
		);
		expect(exists(path.join(modules, '$app'))).toBe(false);
		expect(exists(path.join(modules, '.vite'))).toBe(false);

		// What SvelteKit sync does in a private run.
		mkdirSync(path.join(modules, '$app', 'types'), { recursive: true });
		writeFileSync(path.join(modules, '$app', 'tsconfig.json'), '{}\n');
		expect(readdirSync(path.join(sourceModules, '$app'))).toEqual(['marker']);
		expect(readFileSync(path.join(sourceModules, '$app', 'marker'), 'utf8')).toBe('source app\n');
	});

	it('links each isolated-linker package to its store directory, resolved from the private link', () => {
		const { repository } = allocate('private-checkout-isolated-');
		for (const [name, entry] of ISOLATED_PACKAGES) {
			const link = path.join(repository, 'node_modules', name);
			const store = path.join(source, 'node_modules', '.bun', entry, 'node_modules', name);

			expect(path.resolve(path.dirname(link), readlinkSync(link)), name).toBe(
				realpathSync.native(store)
			);
			expect(readFileSync(path.join(link, 'index.js'), 'utf8')).toBe(`export default '${name}';\n`);
		}
	});

	it.skipIf(!POSIX)('refuses to read a tracked path through a linked source ancestor', () => {
		const linked = path.join(directory, 'linked-source');
		const outside = path.join(directory, 'outside');
		mkdirSync(linked);
		git(linked, ['init', '--quiet', '--initial-branch=main']);
		write(linked, 'nested/file.txt', 'tracked\n');
		commitAll(linked, 'Initial');
		write(outside, 'file.txt', 'external bytes\n');
		rmSync(path.join(linked, 'nested'), { recursive: true });
		symlinkSync(outside, path.join(linked, 'nested'), 'dir');
		const prefix = `private-checkout-linked-${randomBytes(6).toString('hex')}-`;

		expect(() => createPrivateCheckout(prefix, linked)).toThrow(/linked source ancestor/);
		expect(readdirSync(TEMP_ROOT).filter((name) => name.startsWith(prefix))).toEqual([]);
	});

	it('removes its directory when setup fails', () => {
		const notARepository = path.join(directory, 'not-a-repository');
		mkdirSync(notARepository);
		const prefix = `private-checkout-failure-${randomBytes(6).toString('hex')}-`;

		expect(() => createPrivateCheckout(prefix, notARepository)).toThrow(/git clone/);
		expect(readdirSync(TEMP_ROOT).filter((name) => name.startsWith(prefix))).toEqual([]);
	});
});

const WORKSPACES = ['packages/*', 'apps/web'];
const STORE_PACKAGES = [
	['root-only', 'root-only@1.0.0'],
	['app-only', 'app-only@1.0.0'],
	['@external/ui-only', '@external+ui-only@1.0.0']
] as const;
const MEMBER_MANIFESTS = ['apps/web', 'packages/ui', 'packages/plain'].map(
	(member) => `${member}/package.json`
);

function storeDirectory(name: string): string {
	const entry = STORE_PACKAGES.find(([candidate]) => candidate === name)![1];
	return path.join('node_modules', '.bun', entry, 'node_modules', name);
}

function linkDirectory(root: string, relative: string, target: string): void {
	const link = path.join(root, relative);
	mkdirSync(path.dirname(link), { recursive: true });
	symlinkSync(path.relative(path.dirname(link), path.join(root, target)), link, 'dir');
}

function createWorkspace(source: string, workspaces: unknown): string {
	write(source, 'package.json', JSON.stringify({ name: 'fixture-root', workspaces }));
	write(source, 'apps/web/package.json', '{"name":"@scope/web"}\n');
	write(source, 'packages/ui/package.json', '{"name":"@scope/ui"}\n');
	write(source, 'packages/plain/package.json', '{"name":"@scope/plain"}\n');
	for (const [name] of STORE_PACKAGES) {
		write(source, path.join(storeDirectory(name), 'index.js'), `module.exports = '${name}';\n`);
	}
	linkDirectory(source, 'node_modules/root-only', storeDirectory('root-only'));
	linkDirectory(source, 'node_modules/@scope/ui', 'packages/ui');
	linkDirectory(source, 'node_modules/@scope/web', 'apps/web');
	write(source, 'node_modules/.bin/root-tool', '#!/bin/sh\n');
	linkDirectory(source, 'apps/web/node_modules/app-only', storeDirectory('app-only'));
	linkDirectory(source, 'apps/web/node_modules/@scope/ui', 'packages/ui');
	write(source, 'apps/web/node_modules/.bin/app-tool', '#!/bin/sh\n');
	write(source, 'apps/web/node_modules/$app/marker', 'source app\n');
	write(source, 'apps/web/node_modules/.vite/marker', 'source cache\n');
	linkDirectory(
		source,
		'packages/ui/node_modules/@external/ui-only',
		storeDirectory('@external/ui-only')
	);
	return source;
}

function createDestination(repository: string, manifests: readonly string[]): string {
	for (const manifest of ['package.json', ...manifests]) write(repository, manifest, '{}\n');
	return repository;
}

function entriesBelow(root: string, relative = ''): string[] {
	return readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
		const child = path.join(relative, entry.name);
		return entry.isDirectory() ? [child, ...entriesBelow(root, child)] : [child];
	});
}

function linkListing(source: string, repository: string): string[] {
	const roots = [
		['private', realpathSync.native(repository)],
		['source', realpathSync.native(source)]
	] as const;
	const posix = (file: string) => file.split(path.sep).join('/');
	return entriesBelow(repository)
		.filter((entry) => lstatSync(path.join(repository, entry)).isSymbolicLink())
		.map((entry) => {
			const target = realpathSync.native(path.join(repository, entry));
			const [label, root] = roots.find(([, candidate]) => target.startsWith(candidate + path.sep))!;
			return `${posix(entry)} -> ${label}/${posix(path.relative(root, target))}`;
		})
		.sort();
}

function moduleDirectories(repository: string): string[] {
	return entriesBelow(repository).filter((entry) => path.basename(entry) === 'node_modules');
}

describe('workspace member dependencies', () => {
	let directory: string;
	const allocated: PrivateCheckout[] = [];
	let count = 0;
	const fresh = (name: string) => path.join(directory, `${name}-${++count}`);

	beforeAll(() => {
		directory = mkdtempSync(path.join(TEMP_ROOT, 'private-checkout-members-'));
	});

	afterAll(() => {
		for (const checkout of allocated) removePrivateCheckout(checkout);
		rmSync(directory, { recursive: true, force: true });
	});

	const checkoutOfWorkspace = (): { source: string; repository: string } => {
		const source = createWorkspace(fresh('source'), WORKSPACES);
		git(source, ['init', '--quiet', '--initial-branch=main']);
		write(source, '.gitignore', 'node_modules\n');
		commitAll(source, 'Workspace');
		const checkout = createPrivateCheckout('private-checkout-members-', source);
		allocated.push(checkout);
		return { source, repository: checkout.repository };
	};

	it('resolves a package installed in one member alone from the private member', () => {
		const { source, repository } = checkoutOfWorkspace();
		const resolved = (member: string, name: string) =>
			realpathSync.native(
				createRequire(path.join(repository, member, 'package.json')).resolve(name)
			);
		const store = (name: string) =>
			realpathSync.native(path.join(source, storeDirectory(name), 'index.js'));

		expect(resolved('apps/web', 'app-only')).toBe(store('app-only'));
		expect(resolved('packages/ui', '@external/ui-only')).toBe(store('@external/ui-only'));
	});

	it('links workspace packages to the private member', () => {
		const { repository } = checkoutOfWorkspace();
		const privateUi = realpathSync.native(path.join(repository, 'packages/ui'));
		write(repository, 'packages/ui/written.cjs', "module.exports = 'private';\n");

		for (const modules of ['node_modules', 'apps/web/node_modules']) {
			expect(realpathSync.native(path.join(repository, modules, '@scope/ui')), modules).toBe(
				privateUi
			);
		}
		expect(
			createRequire(path.join(repository, 'apps/web/package.json'))('@scope/ui/written.cjs')
		).toBe('private');
	});

	it('keeps generated output below a member node_modules private', () => {
		const { source, repository } = checkoutOfWorkspace();
		const modules = path.join(repository, 'apps/web/node_modules');
		const sourceModules = path.join(source, 'apps/web/node_modules');

		expect(lstatSync(modules).isDirectory()).toBe(true);
		expect(realpathSync(path.join(modules, '.bin'))).toBe(
			realpathSync(path.join(sourceModules, '.bin'))
		);
		expect(exists(path.join(modules, '$app'))).toBe(false);
		expect(exists(path.join(modules, '.vite'))).toBe(false);

		write(modules, '$app/marker', 'private app\n');
		expect(readFileSync(path.join(sourceModules, '$app', 'marker'), 'utf8')).toBe('source app\n');
	});

	it('leaves a member out when the destination lacks its package.json', () => {
		const source = createWorkspace(fresh('source'), WORKSPACES);
		const repository = createDestination(fresh('repository'), [
			'packages/ui/package.json',
			'packages/plain/package.json'
		]);
		write(repository, 'apps/web/README.md', 'no manifest\n');

		linkDependencies(source, repository);

		expect(exists(path.join(repository, 'apps/web/node_modules'))).toBe(false);
		expect(realpathSync.native(path.join(repository, 'node_modules/@scope/web'))).toBe(
			realpathSync.native(path.join(source, 'apps/web'))
		);
		expect(realpathSync.native(path.join(repository, 'node_modules/@scope/ui'))).toBe(
			realpathSync.native(path.join(repository, 'packages/ui'))
		);
	});

	it('links the same members from every pattern form that names them', () => {
		const listing = (workspaces: (source: string) => unknown) => {
			const source = fresh('source');
			createWorkspace(source, workspaces(source));
			const repository = createDestination(fresh('repository'), MEMBER_MANIFESTS);
			linkDependencies(source, repository);
			expect(exists(path.join(repository, 'packages/plain/node_modules'))).toBe(false);
			return linkListing(source, repository);
		};
		const store = (name: string) => `source/${storeDirectory(name).split(path.sep).join('/')}`;
		const arrayForm = listing(() => WORKSPACES);

		expect(arrayForm).toEqual(
			[
				'apps/web/node_modules/.bin -> source/apps/web/node_modules/.bin',
				'apps/web/node_modules/@scope/ui -> private/packages/ui',
				`apps/web/node_modules/app-only -> ${store('app-only')}`,
				'node_modules/.bin -> source/node_modules/.bin',
				'node_modules/@scope/ui -> private/packages/ui',
				'node_modules/@scope/web -> private/apps/web',
				`node_modules/root-only -> ${store('root-only')}`,
				`packages/ui/node_modules/@external/ui-only -> ${store('@external/ui-only')}`
			].sort()
		);
		expect(listing(() => ({ packages: WORKSPACES }))).toEqual(arrayForm);
		expect(listing(() => ['packages/*', 'packages/ui', 'apps/web'])).toEqual(arrayForm);
		expect(listing(() => ['.', '**'])).toEqual(arrayForm);
		expect(
			listing((source) => {
				const absolute = source.split(path.sep).join('/');
				return [`${absolute}/packages/*`, `${absolute}/apps/web`];
			})
		).toEqual(arrayForm);
	});

	it.each([
		['an installed source', true],
		['a source without a root node_modules', false]
	])('refuses a workspace exclusion pattern in %s before it writes', (_, installed) => {
		const source = createWorkspace(fresh('source'), ['packages/*', '!packages/excluded']);
		write(source, 'packages/excluded/package.json', '{"name":"@scope/excluded"}\n');
		write(source, 'packages/excluded/node_modules/excluded-only/index.js', 'excluded\n');
		if (!installed) rmSync(path.join(source, 'node_modules'), { recursive: true });
		const repository = createDestination(fresh('repository'), [
			...MEMBER_MANIFESTS,
			'packages/excluded/package.json'
		]);

		expect(() => linkDependencies(source, repository)).toThrow('!packages/excluded');
		expect(moduleDirectories(repository)).toEqual([]);
	});

	it('refuses a member pattern that leaves the source and writes nothing outside the destination', () => {
		const sourceSide = fresh('source-side');
		const repositorySide = fresh('repository-side');
		const source = createWorkspace(path.join(sourceSide, 'source'), [...WORKSPACES, '../outside']);
		write(sourceSide, 'outside/package.json', '{"name":"outside"}\n');
		write(sourceSide, 'outside/node_modules/outside-only/index.js', 'outside\n');
		const repository = createDestination(path.join(repositorySide, 'repository'), MEMBER_MANIFESTS);
		write(repositorySide, 'outside/package.json', '{"name":"outside"}\n');
		write(repositorySide, 'outside/marker', 'outside\n');

		expect(() => linkDependencies(source, repository)).toThrow(/leaves the private checkout/);
		expect(moduleDirectories(repository)).toEqual([]);
		expect(readFileSync(path.join(repositorySide, 'outside/marker'), 'utf8')).toBe('outside\n');
		expect(exists(path.join(repositorySide, 'outside/node_modules'))).toBe(false);
	});

	it('refuses a member below a linked destination directory and writes nothing through it', () => {
		const source = createWorkspace(fresh('source'), WORKSPACES);
		const outside = fresh('outside-packages');
		write(outside, 'ui/package.json', '{}\n');
		write(outside, 'ui/marker', 'outside\n');
		const repository = createDestination(fresh('repository'), ['apps/web/package.json']);
		symlinkSync(outside, path.join(repository, 'packages'), POSIX ? 'dir' : 'junction');

		expect(() => linkDependencies(source, repository)).toThrow(/linked ancestor/);
		expect(moduleDirectories(repository)).toEqual([]);
		expect(readFileSync(path.join(outside, 'ui/marker'), 'utf8')).toBe('outside\n');
		expect(exists(path.join(outside, 'ui/node_modules'))).toBe(false);
	});
});
