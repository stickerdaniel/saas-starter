import path from 'node:path';

export function devRestartFiles(
	env: NodeJS.ProcessEnv = process.env,
	cwd: string = process.cwd()
): string[] {
	return (env.DEV_RESTART_FILES ?? '')
		.split(path.delimiter)
		.filter((entry) => entry !== '')
		.map((entry) => path.resolve(cwd, entry));
}
