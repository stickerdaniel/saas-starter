export const MIGRATION_GATE = 'apps/web/scripts/release/migrations.ts';
export const PLANTED_FAILURE = 'The planted failure stopped the gate after start.';
export const START_NOT_RUNNING = 'Start did not reply running to the planted gate.';

const PLANT = [
	{
		find: ["\t\t\t\t`${migration.module}:${attempt === 0 ? 'start' : 'status'}`", '\t\t\t],'].join(
			'\n'
		),
		replace: [
			"\t\t\t\t`${migration.module}:${attempt === 0 ? 'start' : 'status'}`,",
			`\t\t\t\t...(planted && attempt === 0 ? [${JSON.stringify(JSON.stringify({ restart: true }))}] : [])`,
			'\t\t\t],'
		].join('\n')
	},
	{
		find: "\t\tif (progress.status === 'complete') {",
		replace: [
			"\t\tif (planted && attempt === 0 && progress.status !== 'running')",
			`\t\t\tthrow new DeploymentError('configuration', ${JSON.stringify(START_NOT_RUNNING)});`,
			`\t\tif (planted && attempt === 0) throw new DeploymentError('configuration', ${JSON.stringify(PLANTED_FAILURE)});`,
			"\t\tif (progress.status === 'complete') {"
		].join('\n')
	},
	{
		find: '\tconst run = onTarget(execution, target);',
		replace: [
			'\tconst run = onTarget(execution, target);',
			'\tconst planted = migration === AI_CHAT_HISTORY;'
		].join('\n')
	}
] as const;

export function plantFailure(source: string): string {
	return PLANT.reduce((text, { find, replace }, index) => {
		const matches = text.split(find).length - 1;
		if (matches !== 1)
			throw new Error(
				`${MIGRATION_GATE} no longer matches the plant: anchor ${index + 1} occurs ${matches} times.`
			);
		return text.replace(find, () => replace);
	}, source);
}
