import path from 'node:path';
import { parseGateArgs, runGate } from './cli';
import {
	checkAborted,
	createDeploymentExecution,
	requireCommand,
	type DeploymentExecution
} from './execution';
import { WEB_ROOT } from './target';
import { colors } from './utils';

export const WEB_TOLGEE = path.join(WEB_ROOT, 'node_modules/.bin/tolgee');

export interface TranslationStage {
	readonly environment: 'production' | 'preview' | 'development';
	readonly isPreview: boolean;
}

/** Sync translations with Tolgee (optional, skipped without TOLGEE_API_KEY). */
export async function syncTranslations(
	stage: TranslationStage,
	execution = createDeploymentExecution(),
	tolgee = 'tolgee'
): Promise<void> {
	checkAborted(execution.signal);
	if (!execution.env.TOLGEE_API_KEY) {
		console.log(
			`${colors.yellow}TOLGEE_API_KEY not set, skipping Tolgee sync (using committed translations)${colors.reset}`
		);
		return;
	}
	const tags =
		stage.environment === 'production'
			? ['--tag', 'production', '--untag', 'preview']
			: stage.isPreview
				? ['--tag', 'preview']
				: null;
	if (tags) {
		console.log(`Tagging ${stage.environment} keys...`);
		requireCommand(
			await execution.run({
				command: tolgee,
				args: ['tag', '--filter-extracted', ...tags],
				output: 'inherit'
			}),
			'Tolgee tagging failed.'
		);
	} else {
		console.log(`${colors.yellow}Unknown environment, skipping tagging${colors.reset}`);
	}
	console.log('Pulling latest translations...');
	requireCommand(
		await execution.run({ command: tolgee, args: ['pull'], output: 'inherit' }),
		'Tolgee pull failed.'
	);
}

export function translationEntry(
	args: readonly string[],
	execution: DeploymentExecution
): Promise<void> {
	const values = parseGateArgs(args, { preview: { type: 'boolean', default: false } });
	return syncTranslations(
		values.preview
			? { environment: 'preview', isPreview: true }
			: { environment: 'production', isPreview: false },
		execution,
		WEB_TOLGEE
	);
}

if (import.meta.main) {
	await runGate((execution) => translationEntry(process.argv.slice(2), execution));
}
