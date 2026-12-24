import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync
} from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '../app.ts';
import { httpsStandIn, runStep } from './https-stand-in.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const HOST = 'origin.example.test';
const GATE = 'a1b2c3d4'.repeat(8);
const ACTION = path.join(REPO_ROOT, '.github/actions/connect-host');
const { runs } = Bun.YAML.parse(readFileSync(path.join(ACTION, 'action.yml'), 'utf8')) as {
	runs: { steps: ReadonlyArray<{ name: string; run: string }> };
};
const step = (name: string) => runs.steps.find((candidate) => candidate.name === name)?.run;

const run = (command: string[], env = process.env) => {
	const { exitCode, stdout, stderr } = Bun.spawnSync(command, { env });
	return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
};

const undo: Array<() => unknown> = [];

afterEach(async () => {
	for (const each of undo.splice(0).reverse()) await each();
	await removeTempDirs();
});

const executable = (file: string, lines: readonly string[]) => {
	writeFileSync(file, `${lines.join('\n')}\n`);
	chmodSync(file, 0o755);
};

const LOGGED = ['base64', 'cat', 'curl', 'install', 'rm', 'sha256sum'];

async function previewHost(answers: ReadonlyArray<() => Response>) {
	const dir = await tempDir('connect-');
	const at = (name: string) => path.join(dir, name);
	const tools = at('tools');
	const calls = at('calls');
	mkdirSync(tools);
	writeFileSync(calls, '');
	for (const name of ['host', 'key', 'other'])
		run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', at(name)]);
	writeFileSync(
		at('sshd_config'),
		`HostKey ${at('host')}\nAuthorizedKeysFile ${at('key.pub')}\nStrictModes no\nUsePAM no\nPidFile none\n`
	);
	const cloudflared = [
		'#!/bin/bash',
		`printf 'cloudflared %s\\n' "$*" >> ${calls}`,
		`pid=$PPID; while [ "$pid" -gt 1 ]; do tr '\\0' ' ' < /proc/$pid/cmdline; echo; pid=$(awk '/^PPid/ { print $2 }' /proc/$pid/status); done >> ${at('processes')}`,
		`[[ "$*" == *"x-preview-gate: ${GATE}" ]] || { echo 'bad handshake' >&2; exit 1; }`,
		`if [ -e ${at('refuse')} ]; then rm ${at('refuse')}; exit 1; fi`,
		`exec /usr/sbin/sshd -i -f ${at('sshd_config')} 2> /dev/null`
	].join('\n');
	writeFileSync(at('download'), cloudflared);
	const answered = { probes: 0 };
	const server = await httpsStandIn((request) => {
		const answer = request.headers.has('x-preview-gate')
			? undefined
			: answers[Math.min(answered.probes, answers.length - 1)];
		answered.probes++;
		return answer?.() ?? new Response(null, { status: 500 });
	});
	undo.push(server.stop);

	for (const name of LOGGED)
		executable(path.join(tools, name), [
			'#!/bin/bash',
			`printf '%s %s\\n' ${name} "$*" >> ${calls}`,
			`exec ${Bun.which(name)} "$@"`
		]);
	executable(path.join(tools, 'sleep'), ['#!/bin/sh']);
	executable(path.join(tools, 'gh'), [
		'#!/bin/bash',
		`printf 'gh %s\\n' "$*" >> ${calls}`,
		`if [ -e ${at('unavailable')} ]; then rm ${at('unavailable')}; exit 1; fi`,
		'[ "$3" = 1.2.3 ] || exit 1',
		'while [ "$1" != --output ]; do shift; done',
		`cp ${at('download')} "$2"`
	]);
	executable(path.join(tools, 'docker'), [
		'#!/bin/bash',
		`printf 'docker %s\\n' "$*" >> ${calls}`,
		`ssh ${HOST} echo Connected`
	]);

	const action = at('repo/.github/actions/connect-host');
	mkdirSync(action, { recursive: true });
	mkdirSync(at('repo/docker'));
	writeFileSync(
		at('repo/docker/cloudflared.env'),
		`CLOUDFLARED_VERSION=1.2.3\nCLOUDFLARED_SHA256=${new Bun.CryptoHasher('sha256').update(cloudflared).digest('hex')}\n`
	);
	mkdirSync(at('t'));
	writeFileSync(at('path'), '');
	const secrets = {
		DEPLOY_SSH_KEY: readFileSync(at('key')).toString('base64'),
		DEPLOY_SSH_GATE: GATE
	};
	const env: Record<string, string | undefined> = {
		PATH: `${tools}:${process.env.PATH}`,
		HOME: server.home,
		CURL_HOME: server.home,
		RUNNER_TEMP: at('t'),
		GITHUB_PATH: at('path'),
		GITHUB_ACTION_PATH: action,
		DEPLOY_DOCKER_ENDPOINT: `host=ssh://${userInfo().username}@${HOST}`,
		DEPLOY_SSH_KNOWN_HOSTS: `${HOST} ${readFileSync(at('host.pub'), 'utf8').trim()}`,
		...secrets
	};
	const config = at('t/connect-host/config');
	undo.push(() => existsSync(config) && run(['ssh', '-F', config, '-O', 'exit', HOST]));
	const read = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '');
	const started = (name: string) =>
		read('calls')
			.split('\n')
			.filter((line) => line.startsWith(`${name} `));

	return {
		at,
		config,
		env,
		secrets,
		answered,
		read,
		started,
		async connect(overrides: Record<string, string> = {}) {
			const given = { ...env, ...overrides };
			const install = await runStep(step('Install cloudflared'), given);
			if (install.exitCode !== 0) return install;
			const connected = await runStep(step('Connect to the preview host'), given);
			return {
				exitCode: connected.exitCode,
				stdout: install.stdout + connected.stdout,
				stderr: install.stderr + connected.stderr
			};
		}
	};
}

const blocked = () => new Response('blocked', { status: 403 });

describe('connect-host', () => {
	it('gives the later steps one shared connection to the host', async () => {
		const host = await previewHost([blocked]);
		expect(await host.connect()).toEqual({ exitCode: 0, stdout: 'Connected\n', stderr: '' });

		const added = host.read('path').trim();
		const later = run(['ssh', HOST, 'echo', 'later'], {
			...host.env,
			DEPLOY_SSH_GATE: '',
			PATH: `${added}:${host.env.PATH}`
		});
		expect(later).toEqual({ exitCode: 0, stdout: 'later\n', stderr: '' });
		expect(host.started('cloudflared')).toHaveLength(1);
	});

	it('writes a config that pins the host key and connects through cloudflared', async () => {
		const host = await previewHost([blocked]);
		await host.connect();
		const settings = run(['ssh', '-G', '-F', host.config, HOST]).stdout.split('\n');
		expect(settings).toContain('stricthostkeychecking true');
		expect(settings).toContain(`userknownhostsfile ${host.at('t/connect-host/known_hosts')}`);
		expect(settings).toContain(
			`proxycommand "${host.at('t/connect-host/bin/cloudflared')}" access ssh --hostname %h -H "x-preview-gate: $DEPLOY_SSH_GATE"`
		);
	});

	it('refuses a host with another key', async () => {
		const host = await previewHost([blocked]);
		const { exitCode, stdout } = await host.connect({
			DEPLOY_SSH_KNOWN_HOSTS: `${HOST} ${host.read('other.pub').trim()}`
		});
		expect(exitCode).toBe(1);
		expect(stdout).toContain('Host key verification failed.');
		expect(host.started('docker')).toEqual([]);
	});

	it('runs no cloudflared whose checksum is wrong', async () => {
		const host = await previewHost([blocked]);
		appendFileSync(host.at('download'), '\n');
		const { exitCode, stdout } = await host.connect();
		expect(exitCode).toBe(1);
		expect(stdout).toContain('::error::The checksum of cloudflared 1.2.3 differs');
		expect(existsSync(host.at('t/connect-host/bin/cloudflared'))).toBe(false);
		expect(host.started('cloudflared')).toEqual([]);
	});

	it.each([
		['200', () => new Response('open')],
		['302', () => Response.redirect('https://elsewhere.example.test/', 302)],
		['502', () => new Response(null, { status: 502 })],
		[
			'403 challenge',
			() => new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge' } })
		]
	])(
		'opens no connection when the host answers %s without the header',
		async (answer, response) => {
			const host = await previewHost([response, blocked]);
			const { exitCode, stdout } = await host.connect();
			expect(exitCode).toBe(1);
			expect(stdout).toContain(`::error::${HOST} answered ${answer} to a request without`);
			expect(host.answered.probes).toBe(1);
			expect(host.started('cloudflared')).toEqual([]);
		}
	);

	it('repeats a failed download, a request without an answer and a closed connection', async () => {
		const host = await previewHost([blocked]);
		writeFileSync(host.at('unavailable'), '');
		writeFileSync(host.at('refuse'), '');
		executable(host.at('tools/curl'), [
			'#!/bin/bash',
			`if [[ "$*" == *${HOST}* && ! -e ${host.at('retried')} ]]; then touch ${host.at('retried')}; exit 7; fi`,
			`exec ${Bun.which('curl')} "$@"`
		]);
		expect((await host.connect()).exitCode).toBe(0);
		expect(host.started('gh')).toHaveLength(2);
		expect(host.answered.probes).toBe(1);
		expect(host.started('cloudflared')).toHaveLength(2);
	});

	it('stops after 5 requests without an answer', async () => {
		const host = await previewHost([blocked]);
		executable(host.at('tools/curl'), [
			'#!/bin/bash',
			`[[ "$*" == *${HOST}* ]] && { echo probe >> ${host.at('probes')}; exit 7; }`,
			`exec ${Bun.which('curl')} "$@"`
		]);
		const { exitCode, stdout } = await host.connect();
		expect(exitCode).toBe(1);
		expect(stdout).toContain(`::error::${HOST} did not answer 5 requests.`);
		expect(host.read('probes')).toBe('probe\n'.repeat(5));
		expect(host.started('cloudflared')).toEqual([]);
	});

	it.each([
		['with the right gate secret', {}, 0],
		['with a wrong gate secret', { DEPLOY_SSH_GATE: 'f0'.repeat(32) }, 1]
	])('keeps the secrets out of the log and the process list %s', async (_case, given, exit) => {
		const host = await previewHost([blocked]);
		const { exitCode, stdout, stderr } = await host.connect(given);
		expect(exitCode).toBe(exit);
		const { DEPLOY_SSH_KEY, DEPLOY_SSH_GATE } = { ...host.secrets, ...given };
		const secrets = [
			DEPLOY_SSH_GATE,
			DEPLOY_SSH_KEY,
			...host
				.read('key')
				.split('\n')
				.filter((line) => /^[\w+/=]{20,}$/.test(line))
		];
		expect(host.read('processes')).toContain(`ssh -F ${host.config}`);
		const others = ['base64', 'cat', 'curl', 'docker', 'gh', 'install', 'rm', 'sha256sum'].flatMap(
			host.started
		);
		expect(others.length).toBeGreaterThan(3);
		const seen = [stdout, stderr, others.join('\n'), host.read('processes')].join('\n');
		expect(secrets.filter((secret) => seen.includes(secret))).toEqual([]);
	});

	it('names a key that is no base64 without printing it', async () => {
		const host = await previewHost([blocked]);
		const { exitCode, stdout, stderr } = await host.connect({ DEPLOY_SSH_KEY: host.read('key') });
		expect(exitCode).toBe(1);
		expect(stdout).toBe('::error::DEPLOY_SSH_KEY must be the private key file in base64.\n');
		expect(stderr).not.toContain('OPENSSH');
		expect(host.started('cloudflared')).toEqual([]);
	});

	it.each([
		'DEPLOY_SSH_KEY',
		'DEPLOY_SSH_GATE',
		'DEPLOY_SSH_KNOWN_HOSTS',
		'DEPLOY_DOCKER_ENDPOINT'
	])('names %s when it is not set', async (name) => {
		const host = await previewHost([blocked]);
		const { exitCode, stdout } = await host.connect({ [name]: '' });
		expect(exitCode).toBe(1);
		expect(stdout).toBe(`::error::Set ${name} in the preview-host environment.\n`);
	});

	it.each([
		'ssh://deploy@origin.example.test',
		'host=ssh://origin.example.test',
		'host=ssh://deploy@origin.example.test\nProxyCommand id',
		'host=tcp://origin.example.test'
	])('refuses the endpoint %p', async (endpoint) => {
		const host = await previewHost([blocked]);
		const { exitCode, stdout } = await host.connect({ DEPLOY_DOCKER_ENDPOINT: endpoint });
		expect(exitCode).toBe(1);
		expect(stdout).toContain('::error::DEPLOY_DOCKER_ENDPOINT must have the form');
	});
});
