import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	activeGitIndexFingerprint,
	getStagedFiles,
	isolatedGitEnv,
	sanitizedGitEnv,
	stagedFilesMatchWorktree,
	stagedFilesWithContentAttributes,
	stagedGitEnv
} from './git-context';

const SCRUBBED = [
	'GIT_ALTERNATE_OBJECT_DIRECTORIES',
	'GIT_ATTR_SOURCE',
	'GIT_COMMON_DIR',
	'GIT_CONFIG',
	'GIT_DIR',
	'GIT_GRAFT_FILE',
	'GIT_IMPLICIT_WORK_TREE',
	'GIT_INDEX_FILE',
	'GIT_NO_REPLACE_OBJECTS',
	'GIT_OBJECT_DIRECTORY',
	'GIT_PREFIX',
	'GIT_REPLACE_REF_BASE',
	'GIT_SHALLOW_FILE',
	'GIT_TEMPLATE_DIR',
	'GIT_WORK_TREE'
] as const;
const SCRUBBED_CONFIG = [
	'GIT_CONFIG_PARAMETERS',
	'GIT_CONFIG_COUNT',
	'GIT_CONFIG_GLOBAL',
	'GIT_CONFIG_SYSTEM',
	'GIT_CONFIG_NOSYSTEM',
	'GIT_CONFIG_KEY_0',
	'GIT_CONFIG_VALUE_0'
] as const;
/**
 * A caller that exports this has turned the system attributes file off for its own run. It
 * names no repository, so scrubbing it would only re-enable that file for our children.
 */
const PRESERVED_HARDENING = ['GIT_ATTR_NOSYSTEM'] as const;
const EXTERNAL_INDEX_OPT_IN = 'STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX';

function isolatedValue(key: string): string | undefined {
	if (['GIT_NO_REPLACE_OBJECTS', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_COUNT'].includes(key)) {
		return '1';
	}
	if (key === 'GIT_CONFIG_KEY_0') return 'core.attributesFile';
	if (
		['GIT_GRAFT_FILE', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_VALUE_0'].includes(key)
	) {
		return '';
	}
	return undefined;
}

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = sanitizedGitEnv()): string {
	const result = spawnSync('git', args, { cwd, env, encoding: 'utf-8' });
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout;
}

describe('sanitizedGitEnv', () => {
	const saved = new Map<string, string | undefined>();

	beforeEach(() => {
		for (const key of [...SCRUBBED, ...SCRUBBED_CONFIG, ...PRESERVED_HARDENING]) {
			saved.set(key, process.env[key]);
		}
	});

	afterEach(() => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		saved.clear();
	});

	it('removes Git repository, index, and object-store context', () => {
		for (const key of SCRUBBED) process.env[key] = 'parent-value';
		const env = sanitizedGitEnv();
		for (const key of SCRUBBED) expect(env[key]).toBeUndefined();
	});

	it('preserves command-scoped Git configuration', () => {
		process.env.GIT_CONFIG_PARAMETERS = "'safe.directory'='/checkout'";
		process.env.GIT_CONFIG_COUNT = '1';
		process.env.GIT_CONFIG_KEY_0 = 'core.autocrlf';
		process.env.GIT_CONFIG_VALUE_0 = 'false';
		const env = sanitizedGitEnv();
		expect(env.GIT_CONFIG_PARAMETERS).toBe(process.env.GIT_CONFIG_PARAMETERS);
		expect(env.GIT_CONFIG_COUNT).toBe('1');
		expect(env.GIT_CONFIG_KEY_0).toBe('core.autocrlf');
		expect(env.GIT_CONFIG_VALUE_0).toBe('false');
		delete process.env.GIT_CONFIG_PARAMETERS;
		delete process.env.GIT_CONFIG_COUNT;
		delete process.env.GIT_CONFIG_KEY_0;
		delete process.env.GIT_CONFIG_VALUE_0;
	});

	it('isolates command configuration and pins real ancestry', () => {
		for (const key of [...SCRUBBED, ...SCRUBBED_CONFIG]) process.env[key] = 'parent-value';
		const env = isolatedGitEnv();
		for (const key of [...SCRUBBED, ...SCRUBBED_CONFIG]) {
			expect(env[key], key).toBe(isolatedValue(key));
		}
	});

	it('keeps an inherited attribute hardening and enforces it when isolating', () => {
		process.env.GIT_ATTR_NOSYSTEM = '1';

		expect(sanitizedGitEnv().GIT_ATTR_NOSYSTEM).toBe('1');

		delete process.env.GIT_ATTR_NOSYSTEM;
		expect(sanitizedGitEnv().GIT_ATTR_NOSYSTEM).toBeUndefined();
		expect(isolatedGitEnv().GIT_ATTR_NOSYSTEM).toBe('1');
	});

	it('disables external Git attribute sources for isolated children', () => {
		process.env.GIT_ATTR_SOURCE = 'HEAD';
		const env = isolatedGitEnv();
		const globalAttributes = spawnSync('git', ['var', 'GIT_ATTR_GLOBAL'], {
			env,
			encoding: 'utf8'
		});
		const systemAttributes = spawnSync('git', ['var', 'GIT_ATTR_SYSTEM'], {
			env,
			encoding: 'utf8'
		});

		expect(env.GIT_ATTR_SOURCE).toBeUndefined();
		expect(globalAttributes.status).toBe(0);
		expect(globalAttributes.stdout.trim()).toBe('');
		expect(systemAttributes.status).not.toBe(0);
	});

	it('removes Git context regardless of environment-name casing', () => {
		process.env.git_dir = '/parent/.git';
		process.env.git_index_file = '/parent/.git/index';
		const env = sanitizedGitEnv();
		expect(env.git_dir).toBeUndefined();
		expect(env.git_index_file).toBeUndefined();
		delete process.env.git_dir;
		delete process.env.git_index_file;
	});

	it('preserves unrelated variables without mutating process.env', () => {
		process.env.GIT_DIR = '/parent/.git';
		process.env.MY_UNRELATED_VAR = 'keep-me';
		const env = sanitizedGitEnv();
		expect(env.MY_UNRELATED_VAR).toBe('keep-me');
		expect(process.env.GIT_DIR).toBe('/parent/.git');
		delete process.env.MY_UNRELATED_VAR;
	});
});

describe('staged Git context', () => {
	const saved = new Map<string, string | undefined>();
	let directory = '';
	let repository = '';
	let gitDirectory = '';

	beforeEach(() => {
		for (const key of [...SCRUBBED, EXTERNAL_INDEX_OPT_IN]) saved.set(key, process.env[key]);
		for (const key of [...SCRUBBED, EXTERNAL_INDEX_OPT_IN]) delete process.env[key];
		directory = mkdtempSync(path.join(tmpdir(), 'git-context-'));
		repository = path.join(directory, 'repository');
		mkdirSync(repository);
		git(repository, ['init', '-q', '-b', 'main']);
		git(repository, ['config', 'user.email', 'test@example.com']);
		git(repository, ['config', 'user.name', 'Test']);
		git(repository, ['config', 'commit.gpgsign', 'false']);
		writeFileSync(path.join(repository, 'a.ts'), 'export const a = 1;\n');
		git(repository, ['add', 'a.ts']);
		gitDirectory = git(repository, ['rev-parse', '--absolute-git-dir']).trimEnd();
	});

	afterEach(() => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		saved.clear();
		rmSync(directory, { recursive: true, force: true });
	});

	it.each(['index.lock', 'next-index-123.lock'])(
		'preserves repository temporary index %s',
		(name) => {
			const candidate = path.join(gitDirectory, name);
			writeFileSync(candidate, 'index fixture');
			process.env.GIT_INDEX_FILE = candidate;
			process.env.GIT_DIR = path.join(directory, 'foreign.git');

			expect(stagedGitEnv(repository).GIT_INDEX_FILE).toBe(candidate);
		}
	);

	it('scrubs a Git-owned temporary index from a native parent hook', () => {
		const parent = path.join(directory, 'parent');
		const nested = path.join(parent, 'nested');
		mkdirSync(parent);
		git(parent, ['init', '-q', '-b', 'main']);
		mkdirSync(nested);
		git(nested, ['init', '-q', '-b', 'main']);
		const parentGitDirectory = git(parent, ['rev-parse', '--absolute-git-dir']).trimEnd();
		const parentIndex = path.join(parentGitDirectory, 'index.lock');
		writeFileSync(parentIndex, 'parent index');
		process.env.GIT_INDEX_FILE = parentIndex;

		expect(stagedGitEnv(nested).GIT_INDEX_FILE).toBeUndefined();
	});

	it('fails closed for an unowned external index.lock', () => {
		const external = path.join(directory, 'external');
		mkdirSync(external);
		const candidate = path.join(external, 'index.lock');
		writeFileSync(candidate, 'external index');
		process.env.GIT_INDEX_FILE = candidate;

		expect(() => stagedGitEnv(repository)).toThrow(
			'requires STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX'
		);
	});

	it('fails closed for an unowned arbitrary external index', () => {
		const candidate = path.join(directory, 'release-index');
		writeFileSync(candidate, 'external index');
		process.env.GIT_INDEX_FILE = candidate;

		expect(() => stagedGitEnv(repository)).toThrow(
			'requires STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX'
		);
	});

	it('preserves an explicitly allowed external index.lock', () => {
		const external = path.join(directory, 'external');
		mkdirSync(external);
		const candidate = path.join(external, 'index.lock');
		writeFileSync(candidate, 'external index');
		process.env.GIT_INDEX_FILE = candidate;
		process.env.STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX = '1';

		expect(stagedGitEnv(repository).GIT_INDEX_FILE).toBe(candidate);
	});

	it('anchors a relative index at the discovered Git root after cd', () => {
		const nested = path.join(repository, 'web');
		mkdirSync(nested);
		process.env.GIT_INDEX_FILE = '.git/index';

		expect(stagedGitEnv(nested).GIT_INDEX_FILE).toBe(path.join(gitDirectory, 'index'));
	});

	it('preserves explicitly allowed external indices and object stores', () => {
		const index = path.join(directory, 'release-index');
		const objects = path.join(directory, 'release-objects');
		const alternate = path.join(directory, 'alternate-objects');
		writeFileSync(index, 'index fixture');
		mkdirSync(objects);
		mkdirSync(alternate);
		process.env.GIT_INDEX_FILE = index;
		process.env.STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX = '1';
		process.env.GIT_OBJECT_DIRECTORY = objects;
		process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = alternate;

		const env = stagedGitEnv(repository);
		expect(env.GIT_INDEX_FILE).toBe(index);
		expect(env.GIT_OBJECT_DIRECTORY).toBe(realpathSync(objects));
		expect(env.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBe(alternate);
	});

	it.skipIf(process.platform === 'win32')('accepts a symlinked object directory', () => {
		const target = path.join(directory, 'object-target');
		const link = path.join(directory, 'object-link');
		mkdirSync(target);
		symlinkSync(target, link, 'dir');
		process.env.GIT_OBJECT_DIRECTORY = link;

		expect(stagedGitEnv(repository).GIT_OBJECT_DIRECTORY).toBe(realpathSync(target));
	});

	it('preserves an explicit alternate store with the standard index', () => {
		const alternate = path.join(directory, 'alternate-objects');
		mkdirSync(alternate);
		process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = alternate;

		expect(stagedGitEnv(repository).GIT_ALTERNATE_OBJECT_DIRECTORIES).toBe(alternate);
	});

	it('preserves Git-quoted alternate object paths verbatim', () => {
		const alternate = path.join(directory, 'source:repo', 'objects');
		mkdirSync(alternate, { recursive: true });
		const quoted = JSON.stringify(alternate);
		process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = quoted;

		expect(stagedGitEnv(repository).GIT_ALTERNATE_OBJECT_DIRECTORIES).toBe(quoted);
	});

	it('scrubs an index and object stores inherited from a foreign repository', () => {
		const foreign = path.join(directory, 'foreign.git');
		const objects = path.join(foreign, 'objects');
		mkdirSync(objects, { recursive: true });
		const index = path.join(foreign, 'index');
		writeFileSync(index, 'index fixture');
		process.env.GIT_DIR = foreign;
		process.env.GIT_INDEX_FILE = index;
		process.env.GIT_OBJECT_DIRECTORY = objects;
		process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;

		const env = stagedGitEnv(repository);
		expect(env.GIT_INDEX_FILE).toBeUndefined();
		expect(env.GIT_OBJECT_DIRECTORY).toBeUndefined();
		expect(env.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBeUndefined();
	});

	it('preserves a Git directory ending with whitespace', () => {
		const worktree = path.join(directory, 'separate-worktree');
		const metadata = path.join(directory, 'metadata ');
		git(directory, ['init', '-q', '--separate-git-dir', metadata, worktree]);
		const candidate = path.join(metadata, 'index.lock');
		writeFileSync(candidate, 'index fixture');
		process.env.GIT_INDEX_FILE = candidate;

		expect(stagedGitEnv(worktree).GIT_INDEX_FILE).toBe(candidate);
	});

	it('fails closed for a missing or symlinked explicit index', () => {
		process.env.STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX = '1';
		process.env.GIT_INDEX_FILE = path.join(directory, 'missing-index');
		expect(() => stagedGitEnv(repository)).toThrow('not a regular file');

		if (process.platform !== 'win32') {
			const target = path.join(directory, 'target-index');
			const link = path.join(directory, 'linked-index');
			writeFileSync(target, 'index fixture');
			symlinkSync(target, link);
			process.env.GIT_INDEX_FILE = link;
			expect(() => stagedGitEnv(repository)).toThrow('not a regular file');
		}
	});

	it('fingerprints extended index state', () => {
		const before = activeGitIndexFingerprint(repository);
		git(repository, ['update-index', '--assume-unchanged', 'a.ts']);
		expect(activeGitIndexFingerprint(repository)).not.toBe(before);
	});

	it('enumerates staged paths without applying a replacement for HEAD', () => {
		writeFileSync(path.join(repository, 'safe.md'), '# Initial\n');
		git(repository, ['add', 'safe.md']);
		git(repository, ['commit', '-qm', 'Initial']);
		writeFileSync(path.join(repository, 'a.ts'), 'export const secret = "LIVE_SECRET_VALUE";\n');
		git(repository, ['add', 'a.ts']);
		const replacementTree = git(repository, ['write-tree']).trim();
		const replacementCommit = git(repository, [
			'commit-tree',
			replacementTree,
			'-p',
			'HEAD',
			'-m',
			'Replacement'
		]).trim();
		writeFileSync(path.join(repository, 'safe.md'), '# Changed\n');
		git(repository, ['add', 'safe.md']);
		git(repository, ['replace', 'HEAD', replacementCommit]);

		expect(getStagedFiles(repository).sort()).toEqual(['a.ts', 'safe.md']);
	});

	it('leaves out what a merge takes unchanged from one of its parents', () => {
		const write = (file: string, text: string) => writeFileSync(path.join(repository, file), text);
		const commit = (message: string) => {
			git(repository, ['add', '--all']);
			git(repository, ['commit', '-qm', message]);
		};
		write('both.md', '# Both\n');
		write('deleted.md', '# Deleted\n');
		commit('Base');
		git(repository, ['checkout', '-qb', 'feature']);
		write('both.md', '# Feature\n');
		write('feature.md', '# Feature\n');
		commit('Feature');
		git(repository, ['checkout', '-qb', 'trunk', 'HEAD~1']);
		write('both.md', '# Trunk\n');
		write('trunk.md', '# Trunk\n');
		rmSync(path.join(repository, 'deleted.md'));
		commit('Trunk');
		git(repository, ['checkout', '-q', 'feature']);
		git(repository, ['merge', '--no-commit', '-s', 'ours', 'trunk']);
		git(repository, ['checkout', 'trunk', '--', 'trunk.md']);
		git(repository, ['rm', '-q', 'deleted.md']);
		write('both.md', '# Feature and trunk\n');
		write('added.md', '# Added\n');
		git(repository, ['add', '--all']);

		expect(getStagedFiles(repository).sort()).toEqual(['added.md', 'both.md']);

		git(repository, ['commit', '-qm', 'Merge']);
		write('trunk.md', '# Changed after the merge\n');
		git(repository, ['add', 'trunk.md']);
		expect(getStagedFiles(repository)).toEqual(['trunk.md']);
	});

	it('compares staged and worktree blobs through Git clean filters', () => {
		expect(stagedFilesMatchWorktree(['a.ts'], repository)).toBe(true);
		expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual([]);
		writeFileSync(path.join(repository, 'a.ts'), 'export const a = 2;\n');
		expect(stagedFilesMatchWorktree(['a.ts'], repository)).toBe(false);
	});

	describe('staged content attributes', () => {
		it.each(['corrupt', 'unset', 'unspecified'])(
			'identifies the %s filter rewriting staged content',
			(driver) => {
				const stale = new Date(Date.now() - 60_000);
				utimesSync(path.join(repository, 'a.ts'), stale, stale);
				git(repository, ['update-index', '--refresh']);
				const filter = path.join(directory, 'filter.ts');
				writeFileSync(
					filter,
					'const input = await Bun.stdin.text();\nprocess.stdout.write(input.replace("= 1", "= )"));\n'
				);
				git(repository, [
					'config',
					`filter.${driver}.clean`,
					`bun ${JSON.stringify(filter.replaceAll('\\', '/'))}`
				]);
				git(repository, ['config', `filter.${driver}.required`, 'true']);
				writeFileSync(path.join(repository, '.gitattributes'), `a.ts filter=${driver}\n`);
				git(repository, ['add', '.gitattributes']);
				git(repository, ['add', '--renormalize', 'a.ts']);

				expect(git(repository, ['show', ':a.ts'])).toContain('= )');
				// Retain the existing POSIX hash control; attribute rejection runs on every platform.
				if (process.platform !== 'win32') {
					expect(stagedFilesMatchWorktree(['a.ts'], repository)).toBe(true);
				}
				expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual(['a.ts']);
			}
		);

		it.each(['filter', 'ident', 'working-tree-encoding'])(
			'distinguishes disabled %s states from literal values',
			(attribute) => {
				for (const declaration of [
					attribute,
					`${attribute}=unset`,
					`${attribute}=unspecified`,
					`${attribute}=`,
					`${attribute}=false`
				]) {
					writeFileSync(path.join(repository, '.gitattributes'), `a.ts ${declaration}\n`);
					expect(stagedFilesWithContentAttributes(['a.ts'], repository), declaration).toEqual([
						'a.ts'
					]);
				}
				for (const declaration of [`-${attribute}`, `!${attribute}`]) {
					writeFileSync(path.join(repository, '.gitattributes'), `a.ts ${declaration}\n`);
					expect(stagedFilesWithContentAttributes(['a.ts'], repository), declaration).toEqual([]);
				}
			}
		);

		it('accepts a disabled macro override under broader content attributes', () => {
			const file = 'nested space/[sample].ts';
			mkdirSync(path.join(repository, 'nested space'));
			writeFileSync(path.join(repository, file), 'export const sample = 1;\n');
			git(repository, ['add', '--', file]);
			writeFileSync(
				path.join(repository, '.gitattributes'),
				'* filter=unset ident working-tree-encoding=UTF-16LE\n' +
					'[attr]checked -filter !ident -working-tree-encoding\n' +
					'"nested space/*.ts" checked\n'
			);

			expect(stagedFilesWithContentAttributes(['a.ts', file], repository)).toEqual(['a.ts']);
		});

		it('honors global attributes and higher-priority info overrides', () => {
			const globalAttributes = path.join(directory, 'global attributes');
			writeFileSync(globalAttributes, 'a.ts filter=unspecified\n');
			git(repository, ['config', 'core.attributesFile', globalAttributes]);
			expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual(['a.ts']);

			const infoAttributes = path.join(gitDirectory, 'info', 'attributes');
			writeFileSync(infoAttributes, 'a.ts -filter\n');
			expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual([]);
			writeFileSync(infoAttributes, 'a.ts filter=unset\n');
			expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual(['a.ts']);
		});

		it.each(['index.lock', 'next-index-123.lock', 'external'])(
			'reads missing worktree rules from the active %s without modifying either index',
			(name) => {
				const originalIndex = path.join(gitDirectory, 'index');
				const originalFingerprint = activeGitIndexFingerprint(repository);
				const temporaryIndex = path.join(name === 'external' ? directory : gitDirectory, name);
				copyFileSync(originalIndex, temporaryIndex);
				process.env.GIT_INDEX_FILE = temporaryIndex;
				if (name === 'external') {
					process.env.STATIC_CHECKS_ALLOW_EXTERNAL_GIT_INDEX = '1';
					const objects = path.join(directory, 'active objects');
					mkdirSync(objects);
					process.env.GIT_OBJECT_DIRECTORY = objects;
					process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = path.join(gitDirectory, 'objects');
				}
				writeFileSync(path.join(repository, '.gitattributes'), 'a.ts filter=unset\n');
				git(repository, ['add', '--', '.gitattributes'], stagedGitEnv(repository));
				rmSync(path.join(repository, '.gitattributes'));
				const activeFingerprint = activeGitIndexFingerprint(repository);

				expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual(['a.ts']);
				expect(stagedFilesWithContentAttributes(['a.ts'], repository, sanitizedGitEnv())).toEqual(
					[]
				);
				expect(activeGitIndexFingerprint(repository)).toBe(activeFingerprint);
				expect(activeGitIndexFingerprint(repository, sanitizedGitEnv())).toBe(originalFingerprint);
			}
		);

		it('keeps typed selection independent of inherited pathspec modes', () => {
			writeFileSync(path.join(repository, 'b.ts'), 'export const b = 1;\n');
			git(repository, ['add', 'b.ts']);
			writeFileSync(path.join(repository, '.gitattributes'), 'a.ts filter=unset\n');
			const env = {
				...stagedGitEnv(repository),
				GIT_LITERAL_PATHSPECS: '1',
				GIT_GLOB_PATHSPECS: '1',
				GIT_NOGLOB_PATHSPECS: '1',
				GIT_ICASE_PATHSPECS: '1'
			};

			expect(stagedFilesWithContentAttributes(['b.ts', 'a.ts'], repository, env)).toEqual(['a.ts']);
			expect(env.GIT_LITERAL_PATHSPECS).toBe('1');
		});

		it('continues to accept ordinary line-ending normalization', () => {
			writeFileSync(path.join(repository, '.gitattributes'), 'a.ts text eol=crlf\n');
			writeFileSync(path.join(repository, 'a.ts'), 'export const a = 1;\r\n');

			expect(stagedFilesWithContentAttributes(['a.ts'], repository)).toEqual([]);
			expect(stagedFilesMatchWorktree(['a.ts'], repository)).toBe(true);
		});
	});

	it.skipIf(process.platform === 'win32')('rejects a staged path replaced by a FIFO', () => {
		const file = path.join(repository, 'a.ts');
		rmSync(file);
		const result = spawnSync('mkfifo', [file], { encoding: 'utf8' });
		if (result.status !== 0) throw new Error(result.stderr);

		expect(() => stagedFilesMatchWorktree(['a.ts'], repository)).toThrow(
			'Unsupported worktree path type'
		);
	});

	it('accepts a symlink placeholder when its raw blob matches', () => {
		const target = Buffer.from('target.ts');
		const objectId = spawnSync('git', ['hash-object', '-w', '--stdin'], {
			cwd: repository,
			env: sanitizedGitEnv(),
			input: target,
			encoding: 'utf-8'
		}).stdout.trim();
		git(repository, ['update-index', '--add', '--cacheinfo', `120000,${objectId},link.ts`]);
		writeFileSync(path.join(repository, 'link.ts'), target);

		expect(stagedFilesMatchWorktree(['link.ts'], repository)).toBe(true);
	});
});
