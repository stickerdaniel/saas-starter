import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '../app.ts';
import { plantMarker } from '../selfhost.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const SERVER = `
import { createServer } from 'node:http';
const server = createServer((_, response) => response.end('app'));
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
process.on('SIGTERM', () => server.close());
`;

async function imageCommand(server: string, plant = (dockerfile: string) => dockerfile) {
	const dockerfile = plant(
		await fs.readFile(path.join(REPO_ROOT, 'docker/node.Dockerfile'), 'utf8')
	);
	const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
	const dir = await tempDir('node-image-');
	for (const [, source, target] of runtime.matchAll(/^COPY (docker\/\S+) (\S+)$/gm))
		await fs.copyFile(path.join(REPO_ROOT, source!), path.join(dir, target!));
	for (const [, script] of runtime.matchAll(/^RUN (.+)$/gm))
		execFileSync('sh', ['-c', script!], { cwd: dir });
	await fs.mkdir(path.join(dir, 'build'));
	await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
	await fs.writeFile(path.join(dir, 'build', 'index.js'), server);
	const [command, ...args] = JSON.parse(/^CMD (.+)$/m.exec(runtime)![1]!) as [string, ...string[]];
	return spawn(command, args, { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] });
}

afterAll(removeTempDirs);

describe('exit status of the web image', () => {
	it('is no success when Swarm stops an unhealthy server that drains cleanly', async () => {
		const server = await imageCommand(SERVER);
		const exit = once(server, 'exit');
		await once(server.stdout, 'data');
		server.kill('SIGTERM');
		expect(await exit).toEqual([143, null]);
	});

	it('is no success when the server ends on its own', async () => {
		expect(await once(await imageCommand(''), 'exit')).toEqual([143, null]);
	});

	it('keeps the status of a crash', async () => {
		expect(await once(await imageCommand('process.exit(7);'), 'exit')).toEqual([7, null]);
	});
});

describe('release marker of the rehearsal', () => {
	it('is served by the image next to the pages of the app', async () => {
		const server = await imageCommand(SERVER, (dockerfile) => plantMarker(dockerfile, 'release-2'));
		const exit = once(server, 'exit');
		const [port] = await once(server.stdout, 'data');
		const read = async (route: string) =>
			(await fetch(`http://127.0.0.1:${String(port).trim()}${route}`)).text();
		expect(await read('/selfhost-marker.txt')).toBe('release-2');
		expect(await read('/')).toBe('app');
		server.kill('SIGTERM');
		await exit;
	});
});
