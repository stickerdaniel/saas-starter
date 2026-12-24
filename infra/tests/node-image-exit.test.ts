import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '../app.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const SERVER = `
import { createServer } from 'node:http';
const server = createServer((_, response) => response.end()).listen(0, '127.0.0.1', () => console.log('listening'));
process.on('SIGTERM', () => server.close());
`;

async function imageCommand(server: string) {
	const dockerfile = await fs.readFile(path.join(REPO_ROOT, 'docker/node.Dockerfile'), 'utf8');
	const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
	const dir = await tempDir('node-image-');
	for (const [, source, target] of runtime.matchAll(/^COPY (docker\/\S+) (\S+)$/gm))
		await fs.copyFile(path.join(REPO_ROOT, source!), path.join(dir, target!));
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
