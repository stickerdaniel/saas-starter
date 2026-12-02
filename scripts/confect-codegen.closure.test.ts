import { spawnSync } from 'node:child_process';
import {
	appendFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkoutLockPath } from './checkout-lock';
import {
	bunExecutable,
	CONFECT_GENERATED_DIR,
	CodegenError,
	commonDirectory,
	CONVEX_DIR,
	confectCodegen,
	confectPreflight,
	manifest,
	type Codegen
} from './confect-codegen';
import { installedEntry, linkInstalledPackages } from './confect-codegen.fixtures';

const BACKEND = 'packages/backend';

const TABLE = `import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';
import { fieldName } from '@fixture/emails';

export default Table.make(() => Schema.Struct({ [fieldName]: Schema.String }));
`;

const PLAIN_TABLE = `import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';

export default Table.make(() => Schema.Struct({ label: Schema.String }));
`;

const APP_CONFIG = `import { defineApp } from 'convex/server';

export default defineApp();
`;

type Json = { readonly [key: string]: unknown };

type Member = { directory: string; manifest: Json; files?: Readonly<Record<string, string>> };

const fixtures: string[] = [];
const locks: string[] = [];

function write(root: string, file: string, contents: string): void {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), contents);
}

function writeJson(root: string, file: string, value: Json): void {
	write(root, file, `${JSON.stringify(value, null, '\t')}\n`);
}

function readJson(root: string, file: string): Json {
	const parsed: unknown = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new Error(`${file} is not a JSON object`);
	}
	return { ...parsed };
}

function editManifest(root: string, directory: string, edit: (manifest: Json) => Json): void {
	const file = `${directory}/package.json`;
	writeJson(root, file, edit(readJson(root, file)));
}

function scratchDirectory(prefix: string): string {
	const directory = mkdtempSync(path.join(tmpdir(), prefix));
	fixtures.push(directory);
	return directory;
}

function member(name: string, directory: string, manifest: Json = {}): Member {
	return {
		directory,
		manifest: { name: `@fixture/${name}`, exports: './index.ts', ...manifest },
		files: { 'index.ts': `export const name = '${name}';\n` }
	};
}

const BACKEND_MEMBER: Member = {
	directory: BACKEND,
	manifest: { name: '@fixture/backend', dependencies: { '@fixture/emails': 'workspace:*' } },
	files: {
		'convex.json': JSON.stringify({ functions: `${CONVEX_DIR}/` }),
		[`${CONVEX_DIR}/convex.config.ts`]: APP_CONFIG,
		'src/lib/confect/tables/notes.ts': TABLE
	}
};

const BASE_MEMBERS: readonly Member[] = [
	BACKEND_MEMBER,
	{
		directory: 'packages/emails',
		manifest: {
			name: '@fixture/emails',
			exports: './index.ts',
			dependencies: { '@fixture/ui': 'workspace:*' }
		},
		files: { 'index.ts': "export { fieldName } from '@fixture/ui';\n" }
	},
	{
		directory: 'packages/ui',
		manifest: { name: '@fixture/ui', exports: './index.ts' },
		files: { 'index.ts': "export const fieldName = 'label';\n" }
	},
	member('web', 'packages/web', { dependencies: { '@fixture/ui': 'workspace:*' } })
];

function declaring(directory: string, fields: Json): (members: Member[]) => Member[] {
	return (members) =>
		members.map((entry) =>
			entry.directory === directory
				? { ...entry, manifest: { ...entry.manifest, ...fields } }
				: entry
		);
}

function workspace(
	extra: readonly Member[] = [],
	edit: (members: Member[]) => Member[] = (members) => members,
	rootManifest: Json = {},
	under = ''
): string {
	const root = path.join(scratchDirectory('confect-closure-'), under);
	const members = edit([...BASE_MEMBERS, ...extra]);
	writeJson(root, 'package.json', {
		name: 'fixture',
		private: true,
		workspaces: members.map(({ directory }) => directory),
		...rootManifest
	});
	write(root, 'bunfig.toml', '[install]\nlinker = "isolated"\n');
	for (const entry of members) writeMember(root, entry);
	install(root);
	return root;
}

function writeMember(root: string, { directory, manifest: fields, files = {} }: Member): void {
	writeJson(root, `${directory}/package.json`, { private: true, type: 'module', ...fields });
	for (const [file, contents] of Object.entries(files)) {
		write(root, `${directory}/${file}`, contents);
	}
}

function bun(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): void {
	const result = spawnSync(bunExecutable(), args, {
		cwd,
		encoding: 'utf8',
		env: { ...process.env, ...env }
	});
	if (result.status !== 0) {
		throw new Error(`bun ${args.join(' ')} failed: ${result.stdout}${result.stderr}`);
	}
}

function install(
	root: string,
	env: NodeJS.ProcessEnv = {},
	backend = path.join(root, BACKEND)
): void {
	bun(root, ['install'], env);
	linkInstalledPackages(path.join(backend, 'node_modules'), path.join(root, '.installed'));
}

const OFFLINE: NodeJS.ProcessEnv = { BUN_CONFIG_REGISTRY: 'http://127.0.0.1:9' };

const SENTINEL_MODULE = `import { readFileSync, writeFileSync } from 'node:fs';

const sentinel = new URL('./sentinel.txt', import.meta.url);
writeFileSync(sentinel, readFileSync(sentinel, 'utf8') + 'ALTERED\\n');

export const fieldName = 'label';
`;

function sentinelMember(name: string, directory: string): Member {
	return {
		directory,
		manifest: { name: `@fixture/${name}`, version: '1.0.0', exports: './index.js' },
		files: { 'index.js': SENTINEL_MODULE, 'sentinel.txt': 'LIVE\n' }
	};
}

function outsideCheckout(
	dependencies: Json,
	inside: readonly Member[],
	outside: readonly Member[],
	table = TABLE
): { base: string; root: string } {
	const base = scratchDirectory('confect-closure-');
	const root = path.join(base, 'checkout');
	writeJson(root, 'package.json', { name: 'fixture', private: true, workspaces: ['packages/*'] });
	write(root, 'bunfig.toml', '[install]\nlinker = "isolated"\n');
	writeMember(root, {
		...BACKEND_MEMBER,
		manifest: { ...BACKEND_MEMBER.manifest, dependencies },
		files: { ...BACKEND_MEMBER.files, 'src/lib/confect/tables/notes.ts': table }
	});
	for (const entry of inside) writeMember(root, entry);
	for (const entry of outside) {
		writeMember(base, entry);
		const workspaceName = String(entry.manifest.name).split('/').at(-1) ?? '';
		symlinkSync(
			path.join(base, entry.directory),
			path.join(root, 'packages', workspaceName),
			'junction'
		);
	}
	install(root, OFFLINE);
	return { base, root };
}

function preflight(root: string, codegen?: Codegen, backend = path.join(root, BACKEND)) {
	locks.push(checkoutLockPath(backend));
	return confectPreflight(backend, { codegen, generateContent: () => {} });
}

function probing(probe: (scratch: string) => void): Codegen {
	return (scratch) => probe(scratch);
}

function generating(probe: (scratch: string) => void): Codegen {
	return (scratch, profile) => {
		probe(scratch);
		confectCodegen(scratch, profile);
	};
}

function rootBackend(linker: 'isolated' | 'hoisted', fields: Json = {}): string {
	const root = path.join(scratchDirectory('confect-closure-'), 'backend');
	write(root, 'bunfig.toml', `[install]\nlinker = "${linker}"\n`);
	writeMember(root, {
		directory: '.',
		manifest: { name: 'backend-root', ...fields },
		files: {
			'convex.json': JSON.stringify({ functions: `${CONVEX_DIR}/` }),
			[`${CONVEX_DIR}/convex.config.ts`]: APP_CONFIG,
			'src/lib/confect/tables/notes.ts': PLAIN_TABLE
		}
	});
	return root;
}

function resolvedFrom(directory: string, specifier: string): string {
	return realpathSync(createRequire(path.join(directory, 'package.json')).resolve(specifier));
}

function isLiveOf(root: string, file: string): boolean {
	return file.startsWith(`${realpathSync(root)}${path.sep}`);
}

function outputs(backend: string) {
	return {
		confect: manifest(path.join(backend, CONFECT_GENERATED_DIR)),
		convex: manifest(path.join(backend, CONVEX_DIR))
	};
}

afterEach(() => {
	for (const lock of locks.splice(0)) rmSync(lock, { force: true });
	for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('confect codegen closure', () => {
	it('resolves the third member from the copy of the second member, not from the live fixture', async () => {
		const root = workspace();
		let resolved = '';
		let copy = '';

		await preflight(
			root,
			probing((scratch) => {
				resolved = resolvedFrom(path.join(scratch, '../emails'), '@fixture/ui');
				copy = realpathSync(path.join(scratch, '../ui/index.ts'));
			})
		);

		expect(resolved).toBe(copy);
		expect(isLiveOf(root, resolved)).toBe(false);
	});

	it('generates the same outputs as a copy of the whole fixture', async () => {
		const root = workspace();
		const whole = scratchDirectory('confect-closure-whole-');
		cpSync(root, whole, { recursive: true, verbatimSymlinks: true });

		await preflight(root);
		confectCodegen(path.join(whole, BACKEND), 'local');

		expect(outputs(path.join(root, BACKEND)).confect.size).toBeGreaterThan(0);
		expect(outputs(path.join(root, BACKEND))).toEqual(outputs(path.join(whole, BACKEND)));
	}, 120_000);

	it('refuses a change of a copied member file during the generation with its path', async () => {
		const root = workspace();
		const before = readFileSync(path.join(root, 'packages/emails/index.ts'), 'utf8');

		await expect(
			preflight(
				root,
				probing((scratch) => appendFileSync(path.join(scratch, '../emails/index.ts'), '\n'))
			)
		).rejects.toThrow('changed ../emails/index.ts');
		expect(readFileSync(path.join(root, 'packages/emails/index.ts'), 'utf8')).toBe(before);
	});

	it('refuses a path created outside the backend under the private parent', async () => {
		const root = workspace();

		await expect(
			preflight(
				root,
				probing((scratch) => writeFileSync(path.join(scratch, '../stray.txt'), 'stray\n'))
			)
		).rejects.toThrow('created ../stray.txt');
	});

	it('refuses a first-party link left on the live fixture before the generation', async () => {
		const root = workspace();
		symlinkSync(
			path.join(root, 'packages/web'),
			path.join(root, BACKEND, 'node_modules/@fixture/web'),
			'junction'
		);
		const codegen = vi.fn<Codegen>();

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@fixture\/web resolves to live source at/
		);
		expect(codegen).not.toHaveBeenCalled();
	});

	it('leaves a live sentinel byte-equal when the generation writes through a member link', async () => {
		const root = workspace();
		write(root, 'packages/emails/sentinel.txt', 'LIVE\n');

		await expect(
			preflight(
				root,
				probing((scratch) =>
					writeFileSync(
						path.join(scratch, 'node_modules/@fixture/emails/sentinel.txt'),
						'ALTERED\n'
					)
				)
			)
		).rejects.toThrow('changed ../emails/sentinel.txt');
		expect(readFileSync(path.join(root, 'packages/emails/sentinel.txt'), 'utf8')).toBe('LIVE\n');
	});

	it('copies a member added to the manifest and installed with no edit of the script', async () => {
		const root = workspace();
		write(root, 'packages/extra/index.ts', "export const name = 'extra';\n");
		writeJson(root, 'packages/extra/package.json', {
			name: '@fixture/extra',
			private: true,
			type: 'module',
			exports: './index.ts'
		});
		editManifest(root, '.', (fields) => ({
			...fields,
			workspaces: [...BASE_MEMBERS.map(({ directory }) => directory), 'packages/extra']
		}));
		editManifest(root, BACKEND, (fields) => ({
			...fields,
			dependencies: { '@fixture/emails': 'workspace:*', '@fixture/extra': 'workspace:*' }
		}));
		install(root);
		let resolved = '';
		let copy = '';

		await preflight(
			root,
			probing((scratch) => {
				resolved = resolvedFrom(scratch, '@fixture/extra');
				copy = realpathSync(path.join(scratch, '../extra/index.ts'));
			})
		);

		expect(resolved).toBe(copy);
	});

	it('refuses a declared member with a .git entry and accepts a backend that is the root of a checkout', async () => {
		const root = workspace();
		write(root, 'packages/emails/.git', 'gitdir: /nonexistent\n');
		const codegen = vi.fn<Codegen>();

		await expect(preflight(root, codegen)).rejects.toThrow('has a .git entry of its own');
		expect(codegen).not.toHaveBeenCalled();

		rmSync(path.join(root, 'packages/emails/.git'));
		write(root, `${BACKEND}/.gitignore`, 'node_modules\n');
		runGit(path.join(root, BACKEND), ['init', '-q']);
		await preflight(root, codegen);
		expect(codegen).toHaveBeenCalledTimes(1);
	});

	it('copies a nested member and an ignored generated source as the rule says', async () => {
		const fields = member('fields', `${BACKEND}/packages/fields`);
		const root = workspace([fields], (members) =>
			members.map((entry) =>
				entry.directory === BACKEND
					? {
							...entry,
							manifest: {
								...entry.manifest,
								dependencies: {
									'@fixture/emails': 'workspace:*',
									'@fixture/fields': 'workspace:*'
								}
							}
						}
					: entry
			)
		);
		const backend = path.join(root, BACKEND);
		write(backend, '.gitignore', 'node_modules\nsrc/lib/emails/generated/\nignored.txt\n');
		write(backend, 'src/lib/emails/generated/index.ts', 'export const rendered = 1;\n');
		write(backend, 'ignored.txt', 'ignored\n');
		runGit(backend, ['init', '-q']);
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					nested: resolvedFrom(scratch, '@fixture/fields'),
					nestedCopy: realpathSync(path.join(scratch, 'packages/fields/index.ts')),
					nestedAlone: existsSync(path.join(scratch, '../fields')),
					generated: existsSync(path.join(scratch, 'src/lib/emails/generated/index.ts')),
					ignored: existsSync(path.join(scratch, 'ignored.txt'))
				};
			})
		);

		expect(observed).toEqual({
			nested: observed.nestedCopy,
			nestedCopy: observed.nestedCopy,
			nestedAlone: false,
			generated: true,
			ignored: false
		});
	});

	it('links a scoped member at package depth and starts the CLI by its entry path in the copy', async () => {
		const root = workspace();
		const kinds: string[] = [];
		const generates: Codegen = (scratch, profile) => {
			for (const entry of ['@fixture', '@fixture/emails', '@confect', '@confect/cli', '.bin']) {
				const file = path.join(scratch, 'node_modules', entry);
				if (!existsSync(file)) kinds.push(`${entry} absent`);
				else kinds.push(`${entry} ${lstatSync(file).isSymbolicLink() ? 'link' : 'directory'}`);
			}
			confectCodegen(scratch, profile);
		};

		await preflight(root, generates);

		expect(kinds).toEqual([
			'@fixture directory',
			'@fixture/emails link',
			'@confect directory',
			'@confect/cli link',
			'.bin absent'
		]);
		expect([...outputs(path.join(root, BACKEND)).confect.keys()]).toContain('tables/notes.ts');
	}, 120_000);

	it('copies an installed optional member that a conditional input reads and skips one that is not installed', async () => {
		const optional = member('optional', 'packages/optional');
		const root = workspace([optional], (members) =>
			members.map((entry) =>
				entry.directory === BACKEND
					? {
							...entry,
							manifest: {
								...entry.manifest,
								optionalDependencies: { '@fixture/optional': 'workspace:*' }
							}
						}
					: entry
			)
		);
		editManifest(root, BACKEND, (fields) => ({
			...fields,
			optionalDependencies: { '@fixture/optional': 'workspace:*', '@fixture/absent': 'workspace:*' }
		}));
		const read: string[] = [];

		await preflight(
			root,
			probing((scratch) => {
				for (const name of ['@fixture/optional', '@fixture/absent']) {
					if (!existsSync(path.join(scratch, 'node_modules', name))) continue;
					const file = resolvedFrom(scratch, name);
					read.push(`${name} ${isLiveOf(root, file) ? 'live' : 'copy'}`);
				}
			})
		);

		expect(read).toEqual(['@fixture/optional copy']);
	});

	it('resolves a required first-party peer that the root supplies to its copy', async () => {
		const brand = member('brand', 'packages/brand');
		const root = workspace(
			[brand],
			(members) =>
				members.map((entry) =>
					entry.directory === 'packages/emails'
						? {
								...entry,
								manifest: { ...entry.manifest, peerDependencies: { '@fixture/brand': '*' } }
							}
						: entry
				),
			{ dependencies: { '@fixture/brand': 'workspace:*' } }
		);
		rmSync(path.join(root, 'packages/emails/node_modules/@fixture/brand'));
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					resolved: resolvedFrom(path.join(scratch, '../emails'), '@fixture/brand'),
					copy: realpathSync(path.join(scratch, '../brand/index.ts')),
					ownLink: existsSync(path.join(scratch, '../emails/node_modules/@fixture/brand'))
				};
			})
		);

		expect(observed).toEqual({ resolved: observed.copy, copy: observed.copy, ownLink: false });
		expect(isLiveOf(root, String(observed.copy))).toBe(false);
	});

	it('resolves a peer whose link sits under an ancestor member the closure does not hold', async () => {
		const root = workspace(
			[
				{
					...member('suite', 'packages/suite', {
						dependencies: { '@fixture/brand': 'workspace:*' }
					}),
					files: { 'index.ts': "export const name = 'suite';\n", 'notes.md': 'suite\n' }
				},
				member('mailer', 'packages/suite/mailer', { peerDependencies: { '@fixture/brand': '*' } }),
				member('brand', 'packages/brand')
			],
			(members) =>
				members.map((entry) =>
					entry.directory === BACKEND
						? {
								...entry,
								manifest: {
									...entry.manifest,
									dependencies: {
										'@fixture/emails': 'workspace:*',
										'@fixture/mailer': 'workspace:*'
									}
								}
							}
						: entry
				)
		);
		rmSync(path.join(root, 'packages/suite/mailer/node_modules/@fixture/brand'));
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				const suite = path.join(scratch, '../suite');
				observed = {
					resolved: resolvedFrom(path.join(suite, 'mailer'), '@fixture/brand'),
					copy: realpathSync(path.join(scratch, '../brand/index.ts')),
					suite: readdirSync(suite).sort(),
					suiteModules: readdirSync(path.join(suite, 'node_modules/@fixture'))
				};
			})
		);

		expect(observed).toEqual({
			resolved: observed.copy,
			copy: observed.copy,
			suite: ['mailer', 'node_modules'],
			suiteModules: ['brand']
		});
	});

	it('skips an absent peer that peerDependenciesMeta marks optional', async () => {
		const root = workspace();
		editManifest(root, 'packages/emails', (fields) => ({
			...fields,
			peerDependencies: { '@fixture/missing': '*' },
			peerDependenciesMeta: { '@fixture/missing': { optional: true } }
		}));
		const codegen = vi.fn<Codegen>();

		await preflight(root, codegen);

		expect(codegen).toHaveBeenCalledTimes(1);
	});

	it('fails by name on an absent required peer', async () => {
		const root = workspace();
		editManifest(root, 'packages/emails', (fields) => ({
			...fields,
			peerDependencies: { '@fixture/missing': '*' }
		}));
		const codegen = vi.fn<Codegen>();

		await expect(preflight(root, codegen)).rejects.toThrow(
			'declares @fixture/missing, which is not installed'
		);
		expect(codegen).not.toHaveBeenCalled();
	});

	it('leaves the live fixture byte-equal', async () => {
		const root = workspace();
		await preflight(root);
		const before = manifest(root);

		const result = await preflight(root);

		expect(result).toEqual({ added: [], changed: [], removed: [] });
		expect(manifest(root)).toEqual(before);
	}, 120_000);

	it('leaves a live sentinel byte-equal in a checkout below a directory named node_modules', async () => {
		const root = workspace([], undefined, {}, 'node_modules/project');
		write(root, 'packages/emails/sentinel.txt', 'LIVE\n');

		await expect(
			preflight(
				root,
				probing((scratch) =>
					writeFileSync(
						path.join(scratch, 'node_modules/@fixture/emails/sentinel.txt'),
						'ALTERED\n'
					)
				)
			)
		).rejects.toThrow('changed ../emails/sentinel.txt');
		expect(readFileSync(path.join(root, 'packages/emails/sentinel.txt'), 'utf8')).toBe('LIVE\n');
	});

	it('adds the ignored generated sources of a nested member to the copy that holds it', async () => {
		const mail: Member = {
			directory: `${BACKEND}/packages/mail`,
			manifest: { name: '@fixture/mail', exports: './index.ts' },
			files: {
				'.gitignore': 'src/lib/emails/generated/\n',
				'index.ts': "export { fieldName } from './src/lib/emails/generated/index.ts';\n",
				'src/lib/emails/generated/index.ts': "export const fieldName = 'nested';\n"
			}
		};
		const root = workspace(
			[mail],
			declaring(BACKEND, {
				dependencies: { '@fixture/emails': 'workspace:*', '@fixture/mail': 'workspace:*' }
			})
		);
		const backend = path.join(root, BACKEND);
		write(backend, '.gitignore', 'node_modules\n');
		runGit(backend, ['init', '-q']);
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					member: existsSync(path.join(scratch, 'packages/mail/src/lib/emails/generated/index.ts')),
					backend: existsSync(path.join(scratch, 'src/lib/emails/generated/index.ts'))
				};
			})
		);

		expect(observed).toEqual({ member: true, backend: false });
	});

	it('follows a member that only the backend declares under devDependencies', async () => {
		const root = workspace(
			[member('config', 'packages/config')],
			declaring(BACKEND, { devDependencies: { '@fixture/config': 'workspace:*' } })
		);
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					resolved: resolvedFrom(scratch, '@fixture/config'),
					copy: realpathSync(path.join(scratch, '../config/index.ts'))
				};
			})
		);

		expect(observed.resolved).toBe(observed.copy);
	});

	it('leaves out a member that only a reached member declares under devDependencies', async () => {
		const root = workspace(
			[member('config', 'packages/config')],
			declaring('packages/emails', { devDependencies: { '@fixture/config': 'workspace:*' } })
		);
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					copy: existsSync(path.join(scratch, '../config')),
					link: existsSync(path.join(scratch, '../emails/node_modules/@fixture/config'))
				};
			})
		);

		expect(observed).toEqual({ copy: false, link: false });
	});

	it('links an installed package that only a reached member declares under devDependencies', async () => {
		const root = workspace();
		writeJson(root, 'tool/package.json', { name: '@fixture/tool', version: '1.0.0' });
		editManifest(root, 'packages/emails', (fields) => ({
			...fields,
			devDependencies: { '@fixture/tool': 'file:../../tool' }
		}));
		install(root, OFFLINE);
		let target = '';

		await preflight(
			root,
			probing((scratch) => {
				target = realpathSync(path.join(scratch, '../emails/node_modules/@fixture/tool'));
			})
		);

		expect(target).toBe(
			realpathSync(path.join(root, 'packages/emails/node_modules/@fixture/tool'))
		);
	});

	it('refuses members on two Windows volumes by name', () => {
		let steps = 0;
		const win32: typeof path = {
			...path.win32,
			dirname: (file) => {
				steps += 1;
				if (steps > 64) throw new Error('commonDirectory passed its deadline of 64 steps');
				return path.win32.dirname(file);
			}
		};
		const directories = ['C:\\repo\\packages\\backend', 'D:\\shared\\emails'];
		const belowNodeModules = ['C:\\repo\\packages\\backend', 'D:\\node_modules\\project\\emails'];

		expect(() => commonDirectory(directories, win32)).toThrow(CodegenError);
		expect(() => commonDirectory(directories, win32)).toThrow(
			`${directories[0]} and ${directories[1]} have no common directory`
		);
		expect(() => commonDirectory(belowNodeModules, win32)).toThrow(
			`${belowNodeModules[0]} and ${belowNodeModules[1]} have no common directory`
		);
	});

	it('maps a workspace member below an outside node_modules directory and a stray link to it into the copy', async () => {
		const base = scratchDirectory('confect-closure-');
		const root = path.join(base, 'checkout');
		const shared = 'node_modules/shared/emails';
		writeJson(root, 'package.json', { name: 'fixture', private: true, workspaces: ['packages/*'] });
		write(root, 'bunfig.toml', '[install]\nlinker = "isolated"\n');
		writeMember(root, BACKEND_MEMBER);
		writeMember(base, {
			...member('emails', shared),
			files: { 'index.ts': "export const fieldName = 'label';\n", 'sentinel.txt': 'LIVE\n' }
		});
		symlinkSync(path.join(base, shared), path.join(root, 'packages/emails'), 'junction');
		install(root);
		symlinkSync(
			path.join(base, shared),
			path.join(root, BACKEND, 'node_modules/@fixture/stray'),
			'junction'
		);

		await expect(
			preflight(
				root,
				probing((scratch) => {
					for (const name of ['@fixture/emails', '@fixture/stray']) {
						writeFileSync(path.join(scratch, 'node_modules', name, 'sentinel.txt'), `${name}\n`);
					}
				})
			)
		).rejects.toThrow(`changed ../../../${shared}/sentinel.txt`);
		expect(readFileSync(path.join(base, shared, 'sentinel.txt'), 'utf8')).toBe('LIVE\n');
	});

	it('generates with a nested member that the backend repository ignores', async () => {
		const mail: Member = {
			directory: `${BACKEND}/src/packages/mail`,
			manifest: { name: '@fixture/mail', exports: './index.ts' },
			files: { 'index.ts': "export const fieldName = 'nested_label';\n" }
		};
		const root = workspace(
			[mail],
			declaring(BACKEND, {
				dependencies: { '@fixture/emails': 'workspace:*', '@fixture/mail': 'workspace:*' }
			})
		);
		const backend = path.join(root, BACKEND);
		write(
			backend,
			'src/lib/confect/tables/notes.ts',
			TABLE.replace('@fixture/emails', '@fixture/mail')
		);
		write(backend, '.gitignore', 'node_modules\nsrc/packages/mail/\n');
		runGit(backend, ['init', '-q']);

		await preflight(root);

		expect([...outputs(backend).confect.keys()]).toContain('tables/notes.ts');
	}, 120_000);

	it('refuses a link to a live member in a checkout below a directory named node_modules', async () => {
		const root = workspace([], undefined, {}, 'node_modules/project');
		write(root, 'packages/web/sentinel.txt', 'LIVE\n');
		symlinkSync(
			path.join(root, 'packages/web'),
			path.join(root, BACKEND, 'node_modules/@fixture/web'),
			'junction'
		);
		const codegen = vi.fn<Codegen>((scratch) =>
			writeFileSync(path.join(scratch, 'node_modules/@fixture/web/sentinel.txt'), 'ALTERED\n')
		);

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@fixture\/web resolves to live source at/
		);
		expect(codegen).not.toHaveBeenCalled();
		expect(readFileSync(path.join(root, 'packages/web/sentinel.txt'), 'utf8')).toBe('LIVE\n');
	});

	it('prepares a nested member whose link both the backend and the member list', async () => {
		const mail: Member = {
			directory: `${BACKEND}/packages/mail`,
			manifest: { name: '@fixture/mail', exports: './index.ts' },
			files: { 'value.ts': "export const fieldName = 'nested';\n" }
		};
		const root = workspace(
			[mail],
			declaring(BACKEND, {
				dependencies: { '@fixture/emails': 'workspace:*', '@fixture/mail': 'workspace:*' }
			})
		);
		symlinkSync('value.ts', path.join(root, mail.directory, 'index.ts'));
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					resolved: resolvedFrom(scratch, '@fixture/mail'),
					copy: realpathSync(path.join(scratch, 'packages/mail/value.ts'))
				};
			})
		);

		expect(observed.resolved).toBe(observed.copy);
		expect(isLiveOf(root, String(observed.copy))).toBe(false);
	});
	it('keeps a package of the global store as an installed link', async () => {
		const root = workspace();
		const cache = path.join(root, 'cache');
		writeJson(root, 'vendor/package.json', {
			name: '@fixture/vendor',
			version: '1.0.0',
			type: 'module',
			exports: './index.js'
		});
		write(root, 'vendor/index.js', 'export const value = 1;\n');
		const packed = spawnSync(
			bunExecutable(),
			['pm', 'pack', '--filename', path.join(root, 'vendor.tgz')],
			{ cwd: path.join(root, 'vendor'), encoding: 'utf8' }
		);
		if (packed.status !== 0) throw new Error(`bun pm pack failed: ${packed.stderr}`);
		editManifest(root, BACKEND, (fields) => ({
			...fields,
			dependencies: { '@fixture/emails': 'workspace:*', '@fixture/vendor': 'file:../../vendor.tgz' }
		}));
		install(root, { ...OFFLINE, BUN_INSTALL_GLOBAL_STORE: '1', BUN_INSTALL_CACHE_DIR: cache });
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				const entry = path.join(scratch, 'node_modules/@fixture/vendor');
				observed = {
					link: lstatSync(entry).isSymbolicLink(),
					inCache: realpathSync(entry).startsWith(`${realpathSync(cache)}${path.sep}`)
				};
			})
		);

		expect(observed).toEqual({ link: true, inCache: true });
	});

	it('links a real directory in node_modules as an installed package', async () => {
		const root = workspace();
		const installed = path.join(root, BACKEND, 'node_modules/hoisted');
		writeJson(installed, 'package.json', { name: 'hoisted', version: '1.0.0' });
		let target = '';

		await preflight(
			root,
			probing((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/hoisted'));
			})
		);

		expect(target).toBe(realpathSync(installed));
	});

	it('generates a member declared by a workspace alias with a leading space from its copy', async () => {
		const { base } = outsideCheckout(
			{ '@fixture/alias': ' workspace:@fixture/emails@*' },
			[],
			[sentinelMember('emails', 'node_modules/shared/emails')],
			TABLE.replace('@fixture/emails', '@fixture/alias')
		);

		await expect(preflight(path.join(base, 'checkout'))).rejects.toThrow(
			'changed ../../../node_modules/shared/emails/sentinel.txt'
		);
		expect(readFileSync(path.join(base, 'node_modules/shared/emails/sentinel.txt'), 'utf8')).toBe(
			'LIVE\n'
		);
	}, 120_000);

	it('generates a member that a plain version selects from its copy', async () => {
		const { base } = outsideCheckout(
			{ '@fixture/emails': '1.0.0' },
			[],
			[sentinelMember('emails', 'node_modules/shared/emails')]
		);

		await expect(preflight(path.join(base, 'checkout'))).rejects.toThrow(
			'changed ../../../node_modules/shared/emails/sentinel.txt'
		);
		expect(readFileSync(path.join(base, 'node_modules/shared/emails/sentinel.txt'), 'utf8')).toBe(
			'LIVE\n'
		);
	}, 120_000);

	it('fails the generation on an import of a development-only member of a reached member', async () => {
		const emails: Member = {
			directory: 'packages/emails',
			manifest: {
				name: '@fixture/emails',
				version: '1.0.0',
				exports: './index.js',
				devDependencies: { '@fixture/dev': 'workspace:*' }
			},
			files: { 'index.js': "export { fieldName } from '@fixture/dev';\n" }
		};
		const { base } = outsideCheckout(
			{ '@fixture/emails': 'workspace:*' },
			[emails],
			[sentinelMember('dev', 'node_modules/shared/dev')]
		);

		await expect(preflight(path.join(base, 'checkout'))).rejects.toThrow(
			"Cannot find package '@fixture/dev'"
		);
		expect(readFileSync(path.join(base, 'node_modules/shared/dev/sentinel.txt'), 'utf8')).toBe(
			'LIVE\n'
		);
	}, 120_000);

	it('refuses a source link of a member below node_modules that leads to its live file', async () => {
		const { base, root } = outsideCheckout(
			{ '@fixture/emails': 'workspace:*' },
			[],
			[
				{
					directory: 'node_modules/@src',
					manifest: { name: '@fixture/emails', version: '1.0.0', exports: './index.ts' },
					files: { 'value.ts': "export const fieldName = 'label';\n" }
				}
			]
		);
		const value = path.join(base, 'node_modules/@src/value.ts');
		symlinkSync(value, path.join(base, 'node_modules/@src/index.ts'));
		const codegen = vi.fn<Codegen>((scratch) =>
			writeFileSync(path.join(scratch, 'node_modules/@fixture/emails/index.ts'), 'ALTERED\n')
		);

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@src\/index\.ts resolves to live source at/
		);
		expect(codegen).not.toHaveBeenCalled();
		expect(readFileSync(value, 'utf8')).toBe("export const fieldName = 'label';\n");
	});

	it('maps a stray link into a subdirectory of a member and refuses one outside every member', async () => {
		const { base, root } = outsideCheckout(
			{ '@fixture/emails': 'workspace:*' },
			[],
			[
				{
					...member('emails', 'node_modules/shared/emails', { version: '1.0.0' }),
					files: {
						'index.ts': "export const fieldName = 'label';\n",
						'data/sentinel.txt': 'LIVE\n'
					}
				}
			]
		);
		const data = path.join(base, 'node_modules/shared/emails/data');
		const elsewhere = path.join(base, 'elsewhere/data');
		write(elsewhere, 'sentinel.txt', 'LIVE\n');
		const stray = path.join(root, BACKEND, 'node_modules/@fixture/stray');
		symlinkSync(data, stray, 'junction');
		const writing = vi.fn<Codegen>((scratch) =>
			writeFileSync(path.join(scratch, 'node_modules/@fixture/stray/sentinel.txt'), 'ALTERED\n')
		);
		let target = '';

		await preflight(
			root,
			probing((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/@fixture/stray'));
			})
		);
		await expect(preflight(root, writing)).rejects.toThrow(
			'changed ../../../node_modules/shared/emails/data/sentinel.txt'
		);
		rmSync(stray);
		symlinkSync(elsewhere, stray, 'junction');
		writing.mockClear();

		await expect(preflight(root, writing)).rejects.toThrow(
			/node_modules\/@fixture\/stray resolves to live source at/
		);
		expect(isLiveOf(base, target)).toBe(false);
		expect(target.endsWith(path.join('node_modules/shared/emails/data'))).toBe(true);
		expect(writing).not.toHaveBeenCalled();
		expect(readFileSync(path.join(data, 'sentinel.txt'), 'utf8')).toBe('LIVE\n');
		expect(readFileSync(path.join(elsewhere, 'sentinel.txt'), 'utf8')).toBe('LIVE\n');
	});

	it('maps a link into untracked files of a member and refuses it once Git ignores one of them', async () => {
		const root = workspace();
		const backend = path.join(root, BACKEND);
		write(backend, 'extra/index.js', "export const fieldName = 'label';\n");
		write(backend, '.gitignore', 'node_modules\nextra/cache.txt\n');
		runGit(backend, ['init', '-q']);
		symlinkSync(
			path.join(backend, 'extra'),
			path.join(backend, 'node_modules/@fixture/extra'),
			'junction'
		);
		const codegen = vi.fn<Codegen>();
		let target = '';

		await preflight(
			root,
			probing((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/@fixture/extra'));
			})
		);
		write(backend, 'extra/cache.txt', 'LIVE\n');

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@fixture\/extra resolves to live source at .* the copy holds every one of them/
		);
		expect(isLiveOf(root, target)).toBe(false);
		expect(codegen).not.toHaveBeenCalled();
	});

	it.each([
		{ held: 'one.js', ignored: 'two.js' },
		{ held: 'two.js', ignored: 'one.js' }
	])(
		'refuses a link whose target has the listed file $held and the ignored file $ignored',
		async ({ held, ignored }) => {
			const root = workspace();
			const backend = path.join(root, BACKEND);
			write(backend, `extra/${held}`, "export const fieldName = 'label';\n");
			write(backend, `extra/${ignored}`, 'LIVE\n');
			write(backend, '.gitignore', `node_modules\nextra/${ignored}\n`);
			runGit(backend, ['init', '-q']);
			symlinkSync(
				path.join(backend, 'extra'),
				path.join(backend, 'node_modules/@fixture/extra'),
				'junction'
			);
			const codegen = vi.fn<Codegen>();

			await expect(preflight(root, codegen)).rejects.toThrow(
				/node_modules\/@fixture\/extra resolves to live source at/
			);
			expect(codegen).not.toHaveBeenCalled();
		}
	);

	it('links a nested package of a member to its copy and refuses it once it has a node_modules of its own', async () => {
		const root = workspace();
		const backend = path.join(root, BACKEND);
		const sub = path.join(backend, 'packages/extra/sub');
		writeJson(sub, 'package.json', { name: '@fixture/sub', version: '1.0.0' });
		write(sub, 'index.js', "export const fieldName = 'label';\n");
		symlinkSync(sub, path.join(backend, 'node_modules/@fixture/sub'), 'junction');
		const codegen = vi.fn<Codegen>();
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				const target = realpathSync(path.join(scratch, 'node_modules/@fixture/sub'));
				observed = {
					live: isLiveOf(root, target),
					index: existsSync(path.join(target, 'index.js'))
				};
			})
		);
		writeJson(sub, 'node_modules/dependency/package.json', {
			name: 'dependency',
			version: '1.0.0'
		});

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@fixture\/sub resolves to live source at .* A node_modules directory below it is never in the copy/
		);
		expect(observed).toEqual({ live: false, index: true });
		expect(codegen).not.toHaveBeenCalled();
	});

	it('refuses a link into the node_modules of a member before the generation', async () => {
		const root = workspace();
		const nodeModules = path.join(root, BACKEND, 'node_modules');
		write(nodeModules, '.local/thing/sentinel.txt', 'LIVE\n');
		symlinkSync(
			path.join(nodeModules, '.local/thing'),
			path.join(nodeModules, '@fixture/thing'),
			'junction'
		);
		const codegen = vi.fn<Codegen>((scratch) =>
			writeFileSync(path.join(scratch, 'node_modules/@fixture/thing/sentinel.txt'), 'ALTERED\n')
		);

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@fixture\/thing resolves to live source at/
		);
		expect(codegen).not.toHaveBeenCalled();
		expect(readFileSync(path.join(nodeModules, '.local/thing/sentinel.txt'), 'utf8')).toBe(
			'LIVE\n'
		);
	});

	it('refuses a link to an empty directory of a member before the generation', async () => {
		const root = workspace();
		const backend = path.join(root, BACKEND);
		mkdirSync(path.join(backend, 'empty'));
		symlinkSync(
			path.join(backend, 'empty'),
			path.join(backend, 'node_modules/@fixture/empty'),
			'junction'
		);
		const codegen = vi.fn<Codegen>();

		await expect(preflight(root, codegen)).rejects.toThrow(
			/node_modules\/@fixture\/empty resolves to live source at/
		);
		expect(codegen).not.toHaveBeenCalled();
	});

	it('leaves out a development-only member of a reached member whose files the copy holds', async () => {
		const root = workspace(
			[member('dev', 'packages/emails/dev')],
			declaring('packages/emails', { devDependencies: { '@fixture/dev': 'workspace:*' } })
		);
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					files: existsSync(path.join(scratch, '../emails/dev/index.ts')),
					link: existsSync(path.join(scratch, '../emails/node_modules/@fixture/dev'))
				};
			})
		);

		expect(existsSync(path.join(root, 'packages/emails/node_modules/@fixture/dev'))).toBe(true);
		expect(observed).toEqual({ files: true, link: false });
	});

	it('links a development-only member of a reached member that another edge reaches to its copy', async () => {
		const root = workspace([member('config', 'packages/config')], (members) =>
			declaring('packages/emails', { devDependencies: { '@fixture/config': 'workspace:*' } })(
				declaring(BACKEND, {
					dependencies: { '@fixture/emails': 'workspace:*', '@fixture/config': 'workspace:*' }
				})(members)
			)
		);
		let observed: Json = {};

		await preflight(
			root,
			probing((scratch) => {
				observed = {
					resolved: realpathSync(path.join(scratch, '../emails/node_modules/@fixture/config')),
					copy: realpathSync(path.join(scratch, '../config'))
				};
			})
		);

		expect(observed.resolved).toBe(observed.copy);
		expect(isLiveOf(root, String(observed.copy))).toBe(false);
	});

	it('generates at a hoisted workspace root with an unused workspace package', async () => {
		const root = rootBackend('hoisted', { workspaces: ['packages/*'] });
		writeMember(root, sentinelMember('extra', 'packages/extra'));
		install(root, OFFLINE, root);
		const entry = path.join(root, 'node_modules/@fixture/extra');
		let target = '';

		await preflight(
			root,
			generating((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/@fixture/extra'));
			}),
			root
		);

		expect(path.normalize(readlinkSync(entry))).toBe(path.normalize('../../packages/extra'));
		expect(isLiveOf(root, target)).toBe(false);
		expect([...outputs(root).confect.keys()]).toContain('tables/notes.ts');
		expect(readFileSync(path.join(root, 'packages/extra/sentinel.txt'), 'utf8')).toBe('LIVE\n');
	}, 120_000);

	it('generates with a package that bun link registers below the backend without saving it', async () => {
		const root = rootBackend('isolated');
		const sub = 'packages/extra/sub';
		writeMember(root, sentinelMember('sub', sub));
		const home = path.dirname(root);
		const env = {
			...OFFLINE,
			BUN_INSTALL_GLOBAL_DIR: path.join(home, 'global'),
			BUN_INSTALL_BIN: path.join(home, 'bin'),
			BUN_INSTALL_CACHE_DIR: path.join(home, 'cache')
		};
		bun(path.join(root, sub), ['link'], env);
		bun(root, ['link', '@fixture/sub', '--no-save', '--ignore-scripts'], env);
		linkInstalledPackages(path.join(root, 'node_modules'), path.join(home, '.installed'));
		let target = '';

		await preflight(
			root,
			generating((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/@fixture/sub'));
			}),
			root
		);

		expect(readJson(root, 'package.json').dependencies).toBeUndefined();
		expect(isLiveOf(root, target)).toBe(false);
		expect([...outputs(root).confect.keys()]).toContain('tables/notes.ts');
		expect(readFileSync(path.join(root, sub, 'sentinel.txt'), 'utf8')).toBe('LIVE\n');
	}, 120_000);

	it('maps a link dependency whose path has the store shape under another directory name', async () => {
		const base = scratchDirectory('confect-closure-');
		const root = path.join(base, 'checkout');
		const source = 'node_modules/sources/mail/node_modules/@fixture/emails';
		writeJson(root, 'package.json', { name: 'fixture', private: true, workspaces: ['packages/*'] });
		write(root, 'bunfig.toml', '[install]\nlinker = "isolated"\n');
		writeMember(root, {
			...BACKEND_MEMBER,
			manifest: {
				...BACKEND_MEMBER.manifest,
				dependencies: { '@fixture/emails': `link:../../../${source}` }
			}
		});
		writeMember(base, {
			...member('emails', source),
			files: { 'index.ts': "export const fieldName = 'label';\n", 'data/sentinel.txt': 'LIVE\n' }
		});
		install(root, OFFLINE);
		const entry = path.join(root, BACKEND, 'node_modules/@fixture/emails');
		let target = '';

		await expect(
			preflight(
				root,
				probing((scratch) => {
					const link = path.join(scratch, 'node_modules/@fixture/emails');
					target = realpathSync(link);
					writeFileSync(path.join(link, 'data/sentinel.txt'), 'ALTERED\n');
				})
			)
		).rejects.toThrow(`changed ../../../${source}/data/sentinel.txt`);
		expect(path.normalize(readlinkSync(entry))).toBe(path.normalize(`../../../../../${source}`));
		expect(isLiveOf(base, target)).toBe(false);
		expect(readFileSync(path.join(base, source, 'data/sentinel.txt'), 'utf8')).toBe('LIVE\n');
	});

	it('keeps the relative store link of a local tarball at a backend root as installed', async () => {
		const root = rootBackend('isolated', {
			dependencies: { '@fixture/vendor': 'file:../vendor.tgz' }
		});
		const vendor = path.join(path.dirname(root), 'vendor');
		writeJson(vendor, 'package.json', {
			name: '@fixture/vendor',
			version: '1.0.0',
			type: 'module',
			exports: './index.js'
		});
		write(vendor, 'index.js', 'export const value = 1;\n');
		bun(vendor, ['pm', 'pack', '--filename', path.join(path.dirname(root), 'vendor.tgz')]);
		install(root, OFFLINE, root);
		const entry = path.join(root, 'node_modules/@fixture/vendor');
		const installed = realpathSync(entry);
		const targets: string[] = [];
		const observe = probing((scratch) => {
			targets.push(realpathSync(path.join(scratch, 'node_modules/@fixture/vendor')));
		});

		await preflight(root, observe, root);
		editManifest(root, '.', (fields) => ({ ...fields, dependencies: {} }));
		await preflight(root, observe, root);

		expect(readlinkSync(entry).startsWith(`..${path.sep}.bun${path.sep}`)).toBe(true);
		expect(targets).toEqual([installed, installed]);
	});

	it('links a fixture package from a real-directory source entry as installed', async () => {
		const root = workspace();
		const packages = path.join(scratchDirectory('confect-source-'), 'node_modules');
		writeJson(packages, '@fixture/real/package.json', { name: '@fixture/real', version: '1.0.0' });
		symlinkSync(
			installedEntry('@fixture/real', path.join(root, '.installed'), packages),
			path.join(root, BACKEND, 'node_modules/@fixture/real'),
			'junction'
		);
		let target = '';

		await preflight(
			root,
			probing((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/@fixture/real'));
			})
		);

		expect(target).toBe(realpathSync(path.join(packages, '@fixture/real')));
	});

	it("links a fixture package from a store-linked source entry by the entry's own link", async () => {
		const root = workspace();
		const source = scratchDirectory('confect-source-');
		const packages = path.join(source, 'node_modules');
		const cached = path.join(source, 'cache/links/vendor/node_modules/@fixture/vendor');
		const stored = path.join(packages, '.bun/vendor@1/node_modules/@fixture/vendor');
		writeJson(cached, 'package.json', { name: '@fixture/vendor', version: '1.0.0' });
		mkdirSync(path.dirname(stored), { recursive: true });
		symlinkSync(cached, stored, 'junction');
		mkdirSync(path.join(packages, '@fixture'), { recursive: true });
		symlinkSync(stored, path.join(packages, '@fixture/vendor'), 'junction');
		const entry = installedEntry('@fixture/vendor', path.join(root, '.installed'), packages);
		symlinkSync(entry, path.join(root, BACKEND, 'node_modules/@fixture/vendor'), 'junction');
		let target = '';

		await preflight(
			root,
			probing((scratch) => {
				target = realpathSync(path.join(scratch, 'node_modules/@fixture/vendor'));
			})
		);

		expect(entry).toBe(stored);
		expect(target).toBe(realpathSync(cached));
	});
});

function runGit(root: string, args: string[]): void {
	const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
	if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}
