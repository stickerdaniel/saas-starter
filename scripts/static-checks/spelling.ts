import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { isIgnoredPath } from './paths';
import { runCommand } from './process';
import { colors, fail, printHeader } from './report';
import { ROUTES, type Routes } from './routes';
import type { CheckRun } from './run';

export function spellcheckFiles(files: string[], routes: Routes = ROUTES): string[] {
	return files.filter((file) => routes.misspell(file) && !isIgnoredPath(file));
}

/** Cross-platform via Bun.which */
function hasMisspell(): boolean {
	return Bun.which('misspell') !== null;
}

export async function checkSpelling<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const { ledger, scopedMode } = run;
	printHeader(run.step++, 'Spell checking');
	if (hasMisspell()) {
		const files = scopedMode
			? ledger.filesFor('misspell')
			: spellcheckFiles(run.fullExistingPaths, run.routed.routes);

		if (files.length === 0) {
			console.log('No files to spell check');
		} else {
			// Batches stay below command line length limits
			const chunkSize = 100;
			for (let i = 0; i < files.length; i += chunkSize) {
				await runCommand('misspell', ['-error', ...files.slice(i, i + chunkSize)], run.atRoot);
			}
		}
		ledger.ran('misspell', files.length);
	} else if (run.ciMode) {
		fail('ERROR: misspell is required in CI but not installed');
	} else {
		console.log(
			`${colors.yellow}WARNING: misspell not installed (skipping spell check)${colors.reset}`
		);
		console.log('Install with: go install github.com/client9/misspell/cmd/misspell@latest');
		ledger.skipped(
			'misspell',
			'not installed',
			scopedMode && ledger.filesFor('misspell').length > 0
		);
	}
	console.log('\n');
}
