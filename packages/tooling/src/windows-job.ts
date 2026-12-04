import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ChildCommand {
	command: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
}

export interface WindowsJobCommandOptions {
	platform?: NodeJS.Platform;
	lifetime?: WindowsJobLifetime;
	inheritEnvironment?: boolean;
}

export interface WindowsJobLifetimeOptions {
	platform?: NodeJS.Platform;
}

export const WINDOWS_JOB_TOKEN_ENV = 'SAAS_STARTER_WINDOWS_JOB_TOKEN';

export interface WindowsJobLifetime {
	pipeName: string;
	token: string;
	setPayload: (payload: string) => void;
	close: () => Promise<void>;
}

export const WINDOWS_JOB_RUNNER = path.join(
	path.resolve(path.dirname(fileURLToPath(import.meta.url))),
	'windows-job-runner.ps1'
);

export async function openWindowsJobLifetime(
	options: WindowsJobLifetimeOptions = {}
): Promise<WindowsJobLifetime | null> {
	if ((options.platform ?? process.platform) !== 'win32') return null;

	const pipeName = `saas-starter-dev-cloud-${process.pid}-${randomUUID()}`;
	const token = randomBytes(32).toString('base64url');
	const pipePath = '\\\\.\\pipe\\' + pipeName;
	const sockets = new Set<Socket>();
	let closed = false;
	let consumed = false;
	let payload: string | null = null;
	const expectedToken = Buffer.from(token);
	const server = createServer((socket) => {
		if (closed || payload === null) {
			socket.destroy();
			return;
		}
		sockets.add(socket);
		socket.setEncoding('utf8');
		socket.setTimeout(3_000, () => socket.destroy());
		socket.on('error', () => {});
		socket.on('close', () => sockets.delete(socket));
		let received = '';
		const onData = (chunk: string) => {
			received += chunk;
			if (received.length > 256) {
				socket.destroy();
				return;
			}
			const newline = received.indexOf('\n');
			if (newline === -1) return;
			const presentedToken = Buffer.from(received.slice(0, newline).replace(/\r$/, ''));
			const authenticated =
				!consumed &&
				presentedToken.length === expectedToken.length &&
				timingSafeEqual(presentedToken, expectedToken);
			if (!authenticated) {
				socket.destroy();
				return;
			}
			consumed = true;
			socket.setTimeout(0);
			socket.off('data', onData);
			socket.write(`${payload}\n`);
		};
		socket.on('data', onData);
	});

	await new Promise<void>((resolve, reject) => {
		const onError = (error: Error) => reject(error);
		server.once('error', onError);
		server.listen(pipePath, () => {
			server.off('error', onError);
			resolve();
		});
	});

	return {
		pipeName,
		token,
		setPayload: (value) => {
			if (payload !== null) throw new Error('Windows Job Object payload is already set.');
			payload = value;
		},
		close: async () => {
			if (closed) return;
			closed = true;
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			});
		}
	};
}

function environmentEntries(
	overrides: NodeJS.ProcessEnv | undefined,
	inheritEnvironment: boolean
): string[] {
	const entries = new Map<string, { name: string; value: string }>();
	for (const environment of inheritEnvironment ? [process.env, overrides] : [overrides]) {
		for (const [name, value] of Object.entries(environment ?? {})) {
			const key = name.toUpperCase();
			if (value === undefined) entries.delete(key);
			else entries.set(key, { name, value });
		}
	}
	return [...entries.values()].map(({ name, value }) => `${name}=${value}`);
}

export function windowsJobCommand(
	command: ChildCommand,
	options: WindowsJobCommandOptions = {}
): ChildCommand {
	if ((options.platform ?? process.platform) !== 'win32') return command;
	if (!options.lifetime) throw new Error('Windows Job Object lifetime is required.');
	const payload = Buffer.from(
		JSON.stringify({
			command: command.command,
			args: command.args,
			environment: environmentEntries(command.env, options.inheritEnvironment ?? true)
		}),
		'utf8'
	).toString('base64');
	options.lifetime.setPayload(payload);
	return {
		command: 'powershell.exe',
		args: [
			'-NoLogo',
			'-NoProfile',
			'-NonInteractive',
			'-ExecutionPolicy',
			'Bypass',
			'-File',
			WINDOWS_JOB_RUNNER,
			options.lifetime.pipeName
		],
		env: Object.assign({} as NodeJS.ProcessEnv, command.env, {
			[WINDOWS_JOB_TOKEN_ENV]: options.lifetime.token
		})
	};
}
