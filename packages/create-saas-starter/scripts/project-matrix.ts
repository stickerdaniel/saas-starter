import { validateTemplateArchive } from '../src/archive.js';
import { DEFAULT_TEMPLATE_SHA, TESTS, isSetNameList } from '../src/options.js';
import { downloadTemplateArchive } from '../src/template.js';

export function projectMatrix(profiles: readonly string[]) {
	if (!isSetNameList(profiles) || profiles.length > 8) {
		throw new Error('Expected distinct template profiles within the 256-job matrix limit.');
	}
	let combinations: string[][] = [[]];
	for (const name of profiles) {
		combinations = [...combinations, ...combinations.map((sets) => [...sets, name])];
	}
	return {
		include: combinations.map((omitted) => ({
			profile: omitted.length ? `without ${omitted.join(', ')}` : 'full',
			omitted,
			suite: omitted.includes(TESTS) ? 'absent' : 'present',
			build_bun: omitted.length ? '' : '1.4.0',
			revision: DEFAULT_TEMPLATE_SHA
		}))
	};
}

if (import.meta.main) {
	const archive = await downloadTemplateArchive(DEFAULT_TEMPLATE_SHA, AbortSignal.timeout(60_000));
	const { profiles } = await validateTemplateArchive(archive, DEFAULT_TEMPLATE_SHA);
	console.log(`projects=${JSON.stringify(projectMatrix(profiles))}`);
}
