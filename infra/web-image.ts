import { spawnSync } from 'node:child_process';
import { dockerHost } from './infra-revision.ts';
import { required } from './inputs.ts';

export const REVISION_LABEL = 'org.opencontainers.image.revision';

export type ImageDocker = (args: readonly string[]) => {
	readonly ok: boolean;
	readonly output: string;
};

export const PULL_FAILED = 'pull failed';

export const refusal = (image: string, reason: string) => `web image ${image}: ${reason}`;

export const otherRevision = (revision: string, sha: string) =>
	`revision ${revision} is not ${sha}`;

export function checkWebImage(image: string, sha: string, docker: ImageDocker): string | undefined {
	const engine = docker(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']);
	if (!engine.ok) return 'the engine reported no platform';
	if (!docker(['pull', '--quiet', image]).ok) return PULL_FAILED;
	const label = docker([
		'image',
		'inspect',
		'--platform',
		engine.output,
		'--format',
		`{{index .Config.Labels "${REVISION_LABEL}"}}`,
		image
	]);
	if (!label.ok) return `platform ${engine.output} unavailable`;
	if (label.output === '')
		return `empty or missing ${REVISION_LABEL} label, rebuild it with --build-arg APP_BUILD_SHA=${sha}`;
	if (label.output !== sha) return otherRevision(label.output, sha);
	return undefined;
}

const engineDocker =
	(endpoint: string): ImageDocker =>
	(args) => {
		const result = spawnSync('docker', ['-H', dockerHost(endpoint), ...args], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'inherit']
		});
		const ok = result.status === 0 && result.error === undefined;
		return { ok, output: ok ? result.stdout.trim() : '' };
	};

if (import.meta.main) {
	const env = process.env;
	const image = required(env, 'WEB_IMAGE');
	const sha = required(env, 'WEB_SHA');
	const reason = checkWebImage(image, sha, engineDocker(required(env, 'WEB_ENDPOINT')));
	if (reason) {
		console.error(refusal(image, reason));
		process.exitCode = 1;
	} else console.log(`web image ${image}: revision ${sha}`);
}
