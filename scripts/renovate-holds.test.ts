import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

type Version = readonly [number, number, number];

interface ScopedHold {
	readonly index: number;
	readonly files: readonly string[];
	readonly packages: readonly string[];
	readonly limit: { readonly operator: '<=' | '<' | '='; readonly version: Version };
}

type Json = Readonly<Record<string, unknown>>;

const root = path.resolve(import.meta.dirname, '..');
const HOLD_KEYS = new Set([
	'description',
	'matchFileNames',
	'matchPackageNames',
	'allowedVersions'
]);
const MANIFEST_PATH = /^(?:[\w.@-]+\/)*package\.json$/;
const PACKAGE_NAME = /^(?:@[a-z\d._-]+\/)?[a-z\d._-]+$/;
const LIMIT = /^(<=|<)?(\d+\.\d+\.\d+)$/;
const EXACT_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const WORKSPACE = /^([\w.@-]+(?:\/[\w.@-]+)*)(\/\*)?$/;
const HOLDING_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const UNREAD_SECTIONS = ['peerDependencies', 'overrides'] as const;

const isJson = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

function readJson(file: string): Json {
	const value: unknown = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
	if (!isJson(value)) throw new Error(`${file} holds no JSON object`);
	return value;
}

function strings(value: unknown, pattern: RegExp): value is readonly string[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((item) => typeof item === 'string' && pattern.test(item))
	);
}

function exactVersion(value: string): Version | undefined {
	const match = EXACT_VERSION.exec(value);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function scopedHold(rule: unknown, index: number): ScopedHold | undefined {
	if (!isJson(rule) || !('matchFileNames' in rule) || !('allowedVersions' in rule)) {
		return undefined;
	}
	const fail = (field: string, value: unknown, reason: string) =>
		new Error(`renovate.json packageRules[${index}].${field} ${JSON.stringify(value)}: ${reason}`);
	for (const [key, value] of Object.entries(rule)) {
		if (!HOLD_KEYS.has(key)) throw fail(key, value, 'a scoped hold has no other key');
	}
	const { description, matchFileNames, matchPackageNames, allowedVersions } = rule;
	if (description !== undefined && typeof description !== 'string') {
		throw fail('description', description, 'is no string');
	}
	if (!strings(matchFileNames, MANIFEST_PATH)) {
		throw fail('matchFileNames', matchFileNames, 'is no list of relative package.json paths');
	}
	if (!strings(matchPackageNames, PACKAGE_NAME)) {
		throw fail('matchPackageNames', matchPackageNames, 'is no list of package names');
	}
	const limit = typeof allowedVersions === 'string' ? LIMIT.exec(allowedVersions) : null;
	const version = limit && exactVersion(limit[2]!);
	if (!limit || !version) {
		throw fail('allowedVersions', allowedVersions, 'is none of <=x.y.z, <x.y.z and x.y.z');
	}
	const operator = limit[1] === '<=' || limit[1] === '<' ? limit[1] : '=';
	return {
		index,
		files: matchFileNames,
		packages: matchPackageNames,
		limit: { operator, version }
	};
}

function manifests(): ReadonlySet<string> {
	const { workspaces = [] } = readJson('package.json');
	if (!Array.isArray(workspaces)) {
		throw new Error(`package.json workspaces ${JSON.stringify(workspaces)} is no list`);
	}
	const directories = workspaces.flatMap((entry: unknown) => {
		const match = typeof entry === 'string' ? WORKSPACE.exec(entry) : null;
		if (!match) throw new Error(`package.json workspace ${JSON.stringify(entry)} is unsupported`);
		const directory = match[1]!;
		if (!match[2]) return [directory];
		const absolute = path.join(root, directory);
		return existsSync(absolute)
			? readdirSync(absolute).map((child) => `${directory}/${child}`)
			: [];
	});
	return new Set([
		'package.json',
		...directories
			.map((directory) => `${directory}/package.json`)
			.filter((file) => existsSync(path.join(root, file)))
	]);
}

function section(manifest: Json, file: string, name: string): Json {
	const value = manifest[name] ?? {};
	if (!isJson(value)) throw new Error(`${file} ${name} is no object`);
	return value;
}

function compare(left: Version, right: Version): number {
	const index = left.findIndex((part, position) => part !== right[position]);
	return index === -1 ? 0 : Math.sign(left[index]! - right[index]!);
}

function holds(file: string, hold: ScopedHold): boolean {
	const manifest = readJson(file);
	for (const name of UNREAD_SECTIONS) {
		const held = hold.packages.find((pkg) => Object.hasOwn(section(manifest, file, name), pkg));
		if (held) {
			throw new Error(`${file} names the held ${held} in ${name}, which this check does not read`);
		}
	}
	const versions = HOLDING_SECTIONS.flatMap((name) => {
		const declarations = section(manifest, file, name);
		return hold.packages
			.filter((pkg) => Object.hasOwn(declarations, pkg))
			.map((pkg) => {
				const declared = declarations[pkg];
				const version = typeof declared === 'string' ? exactVersion(declared) : undefined;
				if (!version) {
					throw new Error(
						`${file} declares the held ${pkg} as ${JSON.stringify(declared)}, no exact version`
					);
				}
				return compare(version, hold.limit.version);
			});
	});
	return versions.some(
		(order) => ({ '<=': order <= 0, '<': order < 0, '=': order === 0 })[hold.limit.operator]
	);
}

describe('renovate.json', () => {
	it('scopes each version hold to the manifests that declare a held package inside the limit', () => {
		const { packageRules = [] } = readJson('renovate.json');
		if (!Array.isArray(packageRules)) throw new Error('renovate.json packageRules is no list');
		const scoped = packageRules.flatMap((rule: unknown, index) => scopedHold(rule, index) ?? []);
		const inventory = [...manifests()];
		for (const hold of scoped) {
			expect(hold.files.toSorted(), `packageRules[${hold.index}].matchFileNames`).toEqual(
				inventory.filter((file) => holds(file, hold)).toSorted()
			);
		}
	});
});
