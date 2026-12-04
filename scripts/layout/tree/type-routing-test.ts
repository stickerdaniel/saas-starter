export const TYPE_ROUTING_TEST = `import { spawnSync } from 'node:child_process';
import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import {
	creatorPackageState,
	locateOwner,
	routesOf,
	typeRuns,
	type TypeCheck
} from './static-checks';
import { WORKSPACE_CHECK_LAYOUT } from './workspace-check-layout';

const ROOT = path.resolve(import.meta.dirname, '..');
const layout = WORKSPACE_CHECK_LAYOUT;
const { routes } = routesOf(layout);
const tracked = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
	.stdout.split('\\0')
	.filter(Boolean)
	.sort();

function projectFiles(config: string): Set<string> {
	const parsed = ts.getParsedCommandLineOfConfigFile(
		config,
		{},
		{ ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
	);
	return new Set((parsed?.fileNames ?? []).map((file) => path.relative(ROOT, file)));
}

const creatorAbsent = creatorPackageState(layout) === 'absent';
const cases = (Object.keys(layout.typeProjects) as TypeCheck[]).flatMap((check) =>
	Object.entries(layout.typeProjects[check]).flatMap(([owner, project]) =>
		project && !(check === 'cli-types' && creatorAbsent) ? [{ check, owner, project }] : []
	)
);

it.each(cases)('$check runs the project of $owner for a file of $owner', ({ check, owner, project }) => {
	const config = path.join(ROOT, layout.owners[project.runsIn].directory, project.config);
	const included = projectFiles(config);
	const file = tracked.find(
		(candidate) =>
			locateOwner(layout, candidate)[0] === owner && routes[check](candidate) && included.has(candidate)
	);

	expect(file, \`no tracked file of \${owner} that \${check} routes and \${config} includes\`).toBeDefined();
	expect(project.runsIn).toBe(owner);
	expect(typeRuns(layout, check, [file ?? ''])).toEqual([project]);
});
`;
