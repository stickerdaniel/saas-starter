import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './temp-dirs.ts';

export async function httpsStandIn(fetch: (request: Request) => Response | Promise<Response>) {
	const home = await tempDir('https-stand-in-');
	const key = path.join(home, 'key.pem');
	const cert = path.join(home, 'cert.pem');
	const openssl = Bun.spawnSync([
		'openssl',
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-days',
		'1',
		'-subj',
		'/CN=localhost',
		'-addext',
		'subjectAltName=DNS:localhost',
		'-keyout',
		key,
		'-out',
		cert
	]);
	if (openssl.exitCode !== 0) throw new Error(openssl.stderr.toString());
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		tls: { key: Bun.file(key), cert: Bun.file(cert) },
		fetch
	});
	writeFileSync(
		path.join(home, '.curlrc'),
		`insecure\nconnect-to = "::127.0.0.1:${server.port}"\n`
	);
	return {
		home,
		cert,
		host: `localhost:${server.port}`,
		stop: () => server.stop(true),
		[Symbol.asyncDispose]: () => server.stop(true)
	};
}

export async function runStep(script: string | undefined, env: Record<string, string | undefined>) {
	const shell = Bun.spawn(
		['bash', '--noprofile', '--norc', '-eo', 'pipefail', '-c', script ?? 'exit 1'],
		{ env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }
	);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(shell.stdout).text(),
		new Response(shell.stderr).text(),
		shell.exited
	]);
	return { exitCode, stdout, stderr };
}
