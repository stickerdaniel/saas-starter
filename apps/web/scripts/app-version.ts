import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

function hasGitMetadata() {
	let directory = process.cwd();
	while (true) {
		if (existsSync(join(directory, '.git'))) return true;
		const parent = dirname(directory);
		if (parent === directory) return false;
		directory = parent;
	}
}

/**
 * A deterministic, per-commit app version so the client can detect a new
 * deploy and recover from dead chunk hashes. The default build timestamp is
 * non-deterministic across the two CI build steps within one deploy, which
 * breaks the failed-import safety net. Prefer APP_BUILD_SHA, which the deploy
 * stack and the Node image set, fall back to a local git rev, and finally to
 * 'dev' so non-git build hosts and repositories without a commit still get a
 * stable name.
 */
export function appVersion(): string {
	const sha = process.env.APP_BUILD_SHA;
	if (sha) return sha;
	try {
		return execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', hasGitMetadata() ? 'inherit' : 'ignore']
		}).trim();
	} catch {
		return 'dev';
	}
}
