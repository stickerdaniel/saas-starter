import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	admitWorkers,
	thirdPartyLicenses,
	type ThirdPartyLicensesOptions,
	type WorkerRecord
} from './collect';
import {
	cssInputProblems,
	cssPackageName,
	findCssPackageInputs,
	findServiceWorkerEntry,
	type CssPackageInput
} from './inputs';

let root: string;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'third-party-inputs-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function write(relative: string, content = '') {
	const file = path.join(root, relative);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
	return file;
}

const CONFIG = 'third-party-licenses.config.json';

function listed(inputs: readonly CssPackageInput[]) {
	return inputs.map((input) => `${input.directive} ${input.packageName}`);
}

function invoke(hook: unknown, context: object, ...args: unknown[]): unknown {
	const handler = typeof hook === 'object' && hook && 'handler' in hook ? hook.handler : hook;
	if (typeof handler !== 'function') throw new Error('The plugin lacks this hook.');
	return Reflect.apply(handler, context, args);
}

function runClientBuild(options: ThirdPartyLicensesOptions, extraPackages: unknown[] = []) {
	write(CONFIG, JSON.stringify({ extraPackages }));
	const { plugin } = thirdPartyLicenses(options);
	const emitted: string[] = [];
	const context = {
		environment: { name: 'client' },
		error(message: string): never {
			throw new Error(message);
		},
		warn() {},
		emitFile(asset: { fileName: string }) {
			emitted.push(asset.fileName);
			return asset.fileName;
		}
	};
	invoke(plugin.configResolved, context, {
		root,
		command: 'build',
		isWorker: false,
		build: {},
		plugins: []
	});
	try {
		invoke(plugin.buildStart, context);
		invoke(plugin.generateBundle, context, {}, {});
		return { error: null, emitted };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error), emitted };
	}
}

describe('CSS package inputs', () => {
	it('names the package of bare specifiers only', () => {
		expect(cssPackageName('tailwindcss')).toBe('tailwindcss');
		expect(cssPackageName('tailwindcss/theme.css')).toBe('tailwindcss');
		expect(cssPackageName('@tailwindcss/typography')).toBe('@tailwindcss/typography');
		expect(cssPackageName('./local.css')).toBeNull();
		expect(cssPackageName('/abs.css')).toBeNull();
		expect(cssPackageName('https://cdn.example.com/x.css')).toBeNull();
	});

	it('reports package @import and @plugin directives not covered by extraPackages', () => {
		write(
			'src/lib/components/ui/primitives.css',
			["@import 'tailwindcss' source(none);", "@import 'tw-animate-css';"].join('\n')
		);
		write(
			'src/routes/layout.css',
			[
				"@source '..';",
				"@source '../node_modules/svelte-streamdown/**/*';",
				"@plugin '@tailwindcss/typography';",
				"@import './local.css';",
				"@import url('https://fonts.example.com/x.css');",
				"/* @import 'commented-out'; */"
			].join('\n')
		);
		const inputs = findCssPackageInputs(root, ['src']);
		expect(listed(inputs)).toEqual([
			'@import tailwindcss',
			'@import tw-animate-css',
			'@plugin @tailwindcss/typography'
		]);
		const problems = cssInputProblems(
			inputs,
			[
				{ name: 'tailwindcss', components: ['styles'] },
				{ name: 'tw-animate-css', components: ['styles'] }
			],
			CONFIG,
			['src']
		);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("src/routes/layout.css has `@plugin '@tailwindcss/typography'`");
		expect(problems[0]).toContain(
			'add { "name": "@tailwindcss/typography", "components": ["styles"] } to extraPackages'
		);
	});

	it('reads directives after a quoted glob that ends in /** and skips comments and strings', () => {
		write(
			'src/app.css',
			[
				"@source not '../test/**';",
				"@plugin 'pkg-a';",
				"/* @import 'pkg-b'; */",
				'.x { content: "@import \'ghost\'"; }'
			].join('\n')
		);
		expect(listed(findCssPackageInputs(root, ['src']))).toEqual(['@plugin pkg-a']);
	});

	it('stops with the path of a stylesheet that does not parse', () => {
		const file = write('src/broken.css', '.x { color: red;');
		expect(() => findCssPackageInputs(root, ['src'])).toThrow(file);
	});

	it('reports a styles entry that no scanned stylesheet names', () => {
		write('empty/readme.txt', 'no stylesheets');
		const problems = cssInputProblems(
			findCssPackageInputs(root, ['empty']),
			[
				{ name: 'unused-style', components: ['styles'] },
				{ name: 'unused-mixed', components: ['client', 'styles'] },
				{ name: 'unused-repeated', components: ['styles', 'styles'] },
				{ name: 'client-only', components: ['client'] }
			],
			CONFIG,
			['empty']
		);
		expect(problems).toHaveLength(3);
		expect(problems[0]).toContain(`extraPackages in ${CONFIG} lists unused-style`);
		expect(problems[0]).toContain('no stylesheet in empty names it');
		expect(problems[0]).toContain(`or remove its entry from ${CONFIG}.`);
		expect(problems[1]).toContain(`or remove its styles component from ${CONFIG}.`);
		expect(problems[2]).toContain(`or remove its entry from ${CONFIG}.`);
	});

	it('accepts an empty scan without styles entries and an input with a client entry', () => {
		expect(
			cssInputProblems([], [{ name: 'client-only', components: ['client'] }], CONFIG, ['src'])
		).toEqual([]);
		write('src/app.css', "@import 'client-only/base.css';");
		expect(
			cssInputProblems(
				findCssPackageInputs(root, ['src']),
				[{ name: 'client-only', components: ['client'] }],
				CONFIG,
				['src']
			)
		).toEqual([]);
	});
});

describe('repository style packages', () => {
	const ui = (directory: string) => [{ name: '@scope/ui', directory }];

	beforeEach(() => {
		write(
			'app/app.css',
			["@import '@scope/ui/primitives.css';", "@plugin '@scope/ui/plugin';"].join('\n')
		);
		write('packages/ui/styles/primitives.css', "@import 'ui-only-package';");
		write('packages/ui/src/index.ts', 'export {};');
		write('packages/ui/plain/base.css', '.base { color: red; }');
	});

	it('scans a declared directory and drops the inputs of the declared package', () => {
		const inputs = findCssPackageInputs(root, ['app'], ui('packages/ui/styles'));
		expect(inputs).toEqual([
			{
				directive: '@import',
				specifier: 'ui-only-package',
				packageName: 'ui-only-package',
				file: 'packages/ui/styles/primitives.css'
			}
		]);
		expect(
			cssInputProblems(inputs, [{ name: 'ui-only-package', components: ['styles'] }], CONFIG, [
				'app',
				'packages/ui/styles'
			])
		).toEqual([]);
	});

	it('reports the repository package and the missed entry without a declaration', () => {
		const inputs = findCssPackageInputs(root, ['app']);
		expect(listed(inputs)).toEqual(['@import @scope/ui', '@plugin @scope/ui']);
		const problems = cssInputProblems(
			inputs,
			[{ name: 'ui-only-package', components: ['styles'] }],
			CONFIG,
			['app']
		);
		expect(problems).toHaveLength(3);
		expect(problems[0]).toContain("app/app.css has `@import '@scope/ui/primitives.css'`");
		expect(problems[1]).toContain("app/app.css has `@plugin '@scope/ui/plugin'`");
		expect(problems[2]).toContain('lists ui-only-package');
	});

	it('stops for a declared directory without a stylesheet', () => {
		expect(() => findCssPackageInputs(root, ['app'], ui('packages/ui/src'))).toThrow(
			'@scope/ui declares packages/ui/src as its stylesheet directory'
		);
	});

	it('accepts a declared stylesheet without package directives', () => {
		const inputs = findCssPackageInputs(root, ['app'], ui('packages/ui/plain'));
		expect(inputs).toEqual([]);
		expect(cssInputProblems(inputs, [], CONFIG, ['app', 'packages/ui/plain'])).toEqual([]);
	});

	it('applies the declaration in the client build', () => {
		const options = { cssDirectories: ['app'], repositoryStylePackages: ui('packages/ui/plain') };
		expect(runClientBuild(options)).toEqual({
			error: null,
			emitted: ['third-party-licenses.json', 'third-party-licenses.txt']
		});

		const unused = runClientBuild(options, [{ name: 'unused-style', components: ['styles'] }]);
		expect(unused.error).toContain('no stylesheet in app, packages/ui/plain names it');
		expect(unused.emitted).toEqual([]);

		const empty = runClientBuild({
			cssDirectories: ['app'],
			repositoryStylePackages: ui('packages/ui/src')
		});
		expect(empty.error).toContain('@scope/ui declares packages/ui/src as its stylesheet directory');
		expect(empty.emitted).toEqual([]);
	});
});

describe('service worker detection', () => {
	it('finds the default extensionless entry', () => {
		const file = write('src/service-worker.ts');
		expect(findServiceWorkerEntry(path.join(root, 'src/service-worker'))).toBe(file);
	});

	it('finds a directory entry with index.ts', () => {
		const file = write('src/service-worker/index.ts');
		expect(findServiceWorkerEntry(path.join(root, 'src/service-worker'))).toBe(file);
	});

	it('finds a customized entry file and reports none when absent', () => {
		const file = write('src/workers/sw.js');
		expect(findServiceWorkerEntry(path.join(root, 'src/workers/sw.js'))).toBe(file);
		expect(findServiceWorkerEntry(path.join(root, 'src/service-worker'))).toBeNull();
	});
});

describe('worker admission', () => {
	const worker = (name: string, moduleIds: string[] = []): WorkerRecord => ({
		facadeModuleId: `/app/src/${name}.js`,
		entryFileName: `_app/immutable/workers/${name}-hash.js`,
		moduleIds: [`/app/src/${name}.js`, ...moduleIds],
		assetFiles: []
	});

	it('admits emitted external workers and live inline wrappers, including nested ones', () => {
		const live = worker('live', ['/app/src/nested.js?worker&inline']);
		const nested = worker('nested');
		const inline = worker('inline');
		const shared = worker('shared');
		const dead = worker('dead');
		const admitted = admitWorkers(
			['/app/src/page.js', '/app/src/inline.js?worker&inline', '/app/src/live.js?worker'],
			new Set([live.entryFileName]),
			[nested, inline, shared, dead, live]
		);
		expect(admitted).toEqual([nested, inline, live]);
	});

	it('admits inline shared workers only through their exact wrapper', () => {
		const shared = worker('shared');
		expect(admitWorkers(['/app/src/shared.js?sharedworker&inline'], new Set(), [shared])).toEqual([
			shared
		]);
		expect(admitWorkers(['/app/src/shared.js?url'], new Set(), [shared])).toEqual([]);
	});
});
