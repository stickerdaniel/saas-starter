import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const made: string[] = [];

export async function tempDir(prefix: string, parent = os.tmpdir()): Promise<string> {
	await fs.mkdir(parent, { recursive: true });
	const dir = await fs.mkdtemp(path.join(parent, prefix));
	made.push(dir);
	return dir;
}

export async function removeTempDirs(): Promise<void> {
	await Promise.all(made.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
}

export async function envProbe(names: readonly string[]) {
	const dir = await tempDir('env-probe-');
	const script = path.join(dir, 'probe.cjs');
	const output = path.join(dir, 'env.json');
	await fs.writeFile(
		script,
		`const names = ${JSON.stringify(names)};\nrequire('fs').writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(names.map((name) => [name, process.env[name]]))));\n`
	);
	return {
		command: `${process.execPath} ${script} ${output}`,
		read: async () =>
			JSON.parse(await fs.readFile(output, 'utf8')) as Record<string, string | undefined>
	};
}
