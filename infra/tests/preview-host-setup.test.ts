import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '../app.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const SCRIPT = path.join(REPO_ROOT, 'docker/preview-host.sh');
const FIRST_CHANGE = 42;
const TOKEN = { a: 'account', t: 'tunnel', s: 'secret' };
const encoded = (value: unknown) =>
	Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');

let dir = '';
const at = (name: string) => path.join(dir, name);

beforeAll(async () => {
	dir = await tempDir('preview-host-setup-');
	mkdirSync(at('bin'));
	for (const name of ['bash', 'base64', 'cat', 'dirname', 'ssh-keygen', 'tr'])
		symlinkSync(Bun.which(name)!, at(`bin/${name}`));
	for (const [name, line] of [
		['hostname', 'echo preview'],
		['dpkg', 'echo amd64'],
		['apt-get', `exit ${FIRST_CHANGE}`]
	] as const)
		writeFileSync(at(`bin/${name}`), `#!${at('bin/bash')}\n${line}\n`, { mode: 0o755 });
	for (const type of ['ed25519', 'rsa', 'ecdsa'])
		Bun.spawnSync(['ssh-keygen', '-q', '-t', type, '-N', '', '-C', 'a deploy key', '-f', at(type)]);
	writeFileSync(at('two.pub'), readFileSync(at('ed25519.pub'), 'utf8').repeat(2));
	writeFileSync(at('cut.pub'), readFileSync(at('ed25519.pub'), 'utf8').slice(0, 40));
	writeFileSync(at('empty.pub'), '');
});

afterAll(removeTempDirs);

function setUp(key: string, token: string, hostname = 'preview') {
	const { exitCode, stderr } = Bun.spawnSync([at('bin/bash'), SCRIPT, hostname, at(key)], {
		env: { PATH: at('bin') },
		stdin: Buffer.from(token)
	});
	return { exitCode, stderr: stderr.toString() };
}

describe('preview host setup', () => {
	it.each(['ed25519.pub', 'rsa.pub', 'ecdsa.pub'])('starts with the key %s and a token', (key) => {
		expect(setUp(key, `${encoded(TOKEN)}\n`)).toEqual({ exitCode: FIRST_CHANGE, stderr: '' });
	});

	it('takes the token file of an earlier run', () => {
		expect(setUp('ed25519.pub', encoded({ s: 'x', a: 'y', t: 'z', e: 'e' })).exitCode).toBe(
			FIRST_CHANGE
		);
	});

	it.each(['ed25519', 'two.pub', 'cut.pub', 'empty.pub'])(
		'changes nothing when the key file is %s',
		(key) => {
			const { exitCode, stderr } = setUp(key, encoded(TOKEN));
			expect(exitCode).toBe(1);
			expect(stderr).toContain(`${at(key)} must hold exactly one public key.`);
		}
	);

	it.each([
		['empty', ''],
		['a sentence', 'the tunnel token'],
		['base64 of a text', encoded('the tunnel token')],
		['a token without its secret', encoded({ a: 'account', t: 'tunnel' })],
		['a token with an empty secret', encoded({ ...TOKEN, s: '' })],
		['a cut token', encoded({ ...TOKEN, e: 'endpoint' }).slice(0, -8)],
		['2 tokens', `${encoded(TOKEN)}\n${encoded(TOKEN)}\n`]
	])('changes nothing when standard input is %s', (_case, token) => {
		expect(setUp('ed25519.pub', token)).toEqual({
			exitCode: 1,
			stderr: 'Standard input must hold the tunnel token alone.\n'
		});
	});

	it('changes nothing on another machine', () => {
		expect(setUp('ed25519.pub', encoded(TOKEN), 'other').exitCode).toBe(1);
	});
});
