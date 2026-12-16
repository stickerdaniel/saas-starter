import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StartupOutcome } from 'convex-vite';

const MODES: ReadonlySet<string> = new Set(['dev', 'dev:test']);

export function startupReporter({
	projectDir,
	backendUrl,
	urlFile,
	env = process.env
}: {
	projectDir: string;
	backendUrl: string;
	urlFile: string;
	env?: NodeJS.ProcessEnv;
}): (outcome: StartupOutcome) => void {
	const file = env.CONVEX_STARTUP_STATUS_FILE;
	const nonce = env.CONVEX_STARTUP_NONCE;
	const mode = env.CONVEX_STARTUP_MODE;
	let published = false;
	return (outcome) => {
		if (!file || published) return;
		published = true;
		if (readText(urlFile)?.trim() !== backendUrl) return;
		const target = path.resolve(projectDir, file);
		const fromSource = path.relative(path.join(projectDir, 'src'), target);
		let temporary: string | undefined;
		try {
			if (!nonce || mode === undefined || !MODES.has(mode)) {
				throw new Error('the startup nonce or mode is missing');
			}
			if (
				fromSource !== '..' &&
				!fromSource.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(fromSource)
			) {
				throw new Error('the status file must be outside src');
			}
			fs.mkdirSync(path.dirname(target), { recursive: true });
			temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
			fs.writeFileSync(temporary, `${JSON.stringify({ outcome, backendUrl, nonce, mode })}\n`, {
				flag: 'wx',
				mode: 0o600
			});
			fs.renameSync(temporary, target);
			temporary = undefined;
		} catch (error) {
			console.error(
				`[convex] Cannot publish the startup result: ${error instanceof Error ? error.message : String(error)}`
			);
		} finally {
			if (temporary) fs.rmSync(temporary, { force: true });
		}
	};
}

function readText(file: string): string | undefined {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}
