import { fileURLToPath } from 'node:url';
import { runCloudConfectDev } from '@repo/backend/scripts/confect-dev.ts';
import { devRestartFiles } from './dev-restart-files';

export function cloudDevProfileCommands(): Array<[string, string[]]> {
	return [
		['bunx', ['convex', 'env', 'set', 'CAPABILITY_PROFILE', 'preview']],
		['bun', ['scripts/validate-convex-env.ts', '--expected-profile', 'preview']]
	];
}

function preflightCloudDevProfile(): void {
	for (const [command, args] of cloudDevProfileCommands()) {
		const result = Bun.spawnSync([command, ...args], { stdio: ['inherit', 'inherit', 'inherit'] });
		if (result.exitCode !== 0) process.exit(result.exitCode || 1);
	}
}

async function main(): Promise<void> {
	preflightCloudDevProfile();
	process.exit(
		await runCloudConfectDev({
			args: process.argv.slice(2),
			restartFiles: [
				fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
				...devRestartFiles()
			],
			env: { ...process.env }
		})
	);
}

if (import.meta.main) {
	await main();
}
