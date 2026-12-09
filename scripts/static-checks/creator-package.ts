import { lstatSync, readFileSync } from 'fs';
import path from 'path';
import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { MAINTAINER_CLI_SCRIPTS, referencesMaintainerCli } from '../template-setup';
import type { CheckLayout } from './layout';
import { REPO_ROOT } from './paths';
import { fail } from './report';

export function creatorPackageState<O extends Owner>(layout: CheckLayout<O>): 'present' | 'absent' {
	const creator = layout.owners['create-saas-starter'];
	const child = path.join(REPO_ROOT, creator.directory);
	const workflow = path.join(REPO_ROOT, '.github/workflows/create-saas-starter.yml');
	const root = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as unknown;
	if (!root || typeof root !== 'object' || Array.isArray(root)) {
		fail('Invalid root package.json: expected a manifest object.');
	}
	const scripts = (root as { scripts?: unknown }).scripts;
	if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
		fail('Invalid root package.json: expected scripts.');
	}
	const commands = scripts as Record<string, unknown>;
	const names = creator.rootScripts;
	const dispatch = MAINTAINER_CLI_SCRIPTS.filter((name) => Object.hasOwn(commands, name));
	const invoked = Object.values(commands).some(
		(command) => typeof command === 'string' && referencesMaintainerCli(command)
	);
	const inspect = (target: string): ReturnType<typeof lstatSync> | undefined => {
		try {
			return lstatSync(target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw error;
		}
	};
	const childStat = inspect(child);
	const workflowStat = inspect(workflow);
	if (!childStat && !workflowStat && dispatch.length === 0 && !invoked) return 'absent';
	if (
		!childStat?.isDirectory() ||
		childStat.isSymbolicLink() ||
		!workflowStat?.isFile() ||
		workflowStat.isSymbolicLink() ||
		dispatch.length !== names.length ||
		!names.every((name) => typeof commands[name] === 'string') ||
		(names.length > 0 &&
			(typeof commands.postinstall !== 'string' ||
				!commands.postinstall.startsWith('bun run install:cli && ') ||
				typeof commands.test !== 'string' ||
				!commands.test.includes(' && bun run test:cli && ')))
	) {
		fail(
			'Inconsistent creator package: maintain all CLI scripts, workflow, and child, or remove them together during setup.'
		);
	}
	const manifest = inspect(path.join(child, 'package.json'));
	if (!manifest?.isFile() || manifest.isSymbolicLink()) {
		fail('Inconsistent creator package: child package.json is missing or invalid.');
	}
	let childScripts: object = {};
	try {
		const parsed = JSON.parse(readFileSync(path.join(child, 'package.json'), 'utf8')) as unknown;
		const declared =
			parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as { scripts?: unknown }).scripts
				: undefined;
		if (
			!declared ||
			typeof declared !== 'object' ||
			Array.isArray(declared) ||
			Object.values(declared).some((command) => typeof command !== 'string')
		)
			throw new Error('Invalid child scripts');
		childScripts = declared;
	} catch {
		fail('Inconsistent creator package: child package.json is malformed.');
	}
	const missing = creator.ownScripts.filter((name) => !Object.hasOwn(childScripts, name));
	if (missing.length > 0) {
		fail(`Inconsistent creator package: its package.json lacks the scripts ${missing.join(', ')}.`);
	}
	return 'present';
}
