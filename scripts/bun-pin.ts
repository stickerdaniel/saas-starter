import { readFileSync } from 'fs';
import path from 'path';

const PIN = /^bun@(\d+\.\d+\.\d+)(?:\+|$)/;
const RELEASE = /^\d+\.\d+\.\d+(?=[-+]|$)/;

export function bunPinRefusal(found: string, packageManager: unknown): string | undefined {
	const pinned = typeof packageManager === 'string' ? PIN.exec(packageManager)?.[1] : undefined;
	if (pinned === undefined) return undefined;
	const release = RELEASE.exec(found)?.[0];
	if (release !== undefined && release.localeCompare(pinned, 'en', { numeric: true }) >= 0) {
		return undefined;
	}
	return (
		`Bun ${found} runs here, and package.json pins Bun ${pinned}. ` +
		'An older Bun can link other dependency versions than the pinned one, and lint then fails without naming Bun.'
	);
}

export function refuseOlderBun(root: string, nextStep: string): void {
	const manifest: { packageManager?: unknown } = JSON.parse(
		readFileSync(path.join(root, 'package.json'), 'utf8')
	);
	const refusal = bunPinRefusal(Bun.version, manifest.packageManager);
	if (refusal === undefined) return;
	console.error(`\x1b[31m${refusal}\x1b[0m`);
	console.error(nextStep);
	process.exit(1);
}
