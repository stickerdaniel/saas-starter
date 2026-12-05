import { checkAborted, createDeploymentExecution, requireCommand } from './execution';
import { colors } from './utils';

export interface TranslationStage {
	readonly environment: 'production' | 'preview' | 'development';
	readonly isPreview: boolean;
}

/** Sync translations with Tolgee (optional, skipped without TOLGEE_API_KEY). */
export async function syncTranslations(
	stage: TranslationStage,
	execution = createDeploymentExecution()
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
				command: 'tolgee',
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
		await execution.run({ command: 'tolgee', args: ['pull'], output: 'inherit' }),
		'Tolgee pull failed.'
	);
}

if (import.meta.main) {
	const { parseGateArgs, runGate } = await import('./cli');
	await runGate(async (execution) => {
		const values = parseGateArgs(process.argv.slice(2), {
			preview: { type: 'boolean', default: false }
		});
		await syncTranslations(
			values.preview
				? { environment: 'preview', isPreview: true }
				: { environment: 'production', isPreview: false },
			execution
		);
	});
}
