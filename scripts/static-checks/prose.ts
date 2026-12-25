import path from 'path';
import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { findLiteralControlCharacters } from '../../packages/eslint-plugin/src/control-character-policy.js';
import { sanitizeTerminalField } from '../terminal-output';
import {
	checkEnglishText,
	formatEnglishFinding,
	type EnglishFinding
} from '../english-policy/content';
import type { ProseFile, startProseWorkers } from '../english-policy/workers';
import { isIgnoredPath, REPO_ROOT } from './paths';
import { colors, fail, note, printHeader, showTitle } from './report';
import { CHECKOUT_ROUTED, ROUTES, type Routed, type Routes } from './routes';
import type { CheckRun } from './run';

export function authoredTextFiles(files: string[], routes: Routes = ROUTES): string[] {
	return files.filter((file) => routes['literal-control-char'](file) && !isIgnoredPath(file));
}

/** The files of `files` the English prose check reads, each with its kind of prose. */
export function englishProseFiles(
	files: string[],
	proseKind: Routed['proseKind'] = CHECKOUT_ROUTED.proseKind
): ProseFile[] {
	return files.flatMap((file) => {
		const kind = proseKind(file);
		return kind === null || isIgnoredPath(file) ? [] : [[file, kind] as const];
	});
}

export async function englishProseFindings(
	files: readonly ProseFile[],
	readText: (file: string) => Promise<string> = (file) =>
		Bun.file(path.resolve(REPO_ROOT, file)).text()
): Promise<EnglishFinding[]> {
	const findings: EnglishFinding[] = [];
	for (const [file, kind] of files) {
		findings.push(...checkEnglishText(file, await readText(file), kind));
	}
	return findings;
}

export function literalControlCharacterViolations(file: string, text: string): string[] {
	return findLiteralControlCharacters(text).map(
		(finding) =>
			`${file}:${finding.line}:${finding.column + 1}: ${finding.data.codepoint} (${finding.data.category}) is written as a literal character. Remove it or replace it with visible whitespace; inside a string or template, write ${finding.data.escape}.`
	);
}

/**
 * Literal control and bidirectional-formatting characters in authored text.
 * ESLint covers code; this reaches source formats it does not parse.
 */
export async function checkLiteralControlCharacters<O extends Owner>(
	run: CheckRun<O>
): Promise<void> {
	printHeader(run.step++, 'Literal control characters');
	const files = run.scopedMode
		? run.ledger.filesFor('literal-control-char')
		: authoredTextFiles(run.fullExistingPaths, run.routed.routes);
	const violations: string[] = [];
	for (const file of files) {
		const text = await Bun.file(path.resolve(REPO_ROOT, file)).text();
		violations.push(...literalControlCharacterViolations(file, text));
	}
	if (violations.length > 0) {
		showTitle();
		for (const violation of violations) console.error(`${colors.red}${violation}${colors.reset}`);
		fail(`Found ${violations.length} literal control character violation(s).`);
	}
	note(`Scanned ${files.length} Markdown/text files — no literal control characters found`);
	run.ledger.ran('literal-control-char', files.length);
	note('\n');
}

/**
 * Conservative English-language policy for authored prose. Registered target locale
 * files are exact exemptions. Localized assertions in source stay outside the V1 source
 * scope, because only comments are inspected there. Ignored reports can be checked with
 * `bun scripts/check-english.ts --artifact <path>` or `--stdin-label <label>`. `started`
 * holds the workers a full CI run started over the same files before the earlier steps.
 */
export async function checkEnglishProse<O extends Owner>(
	run: CheckRun<O>,
	started?: ReturnType<typeof startProseWorkers>
): Promise<void> {
	printHeader(run.step++, 'English prose');
	const files = englishProseFiles(
		run.scopedMode ? run.ledger.filesFor('english-prose') : run.fullExistingPaths,
		run.routed.proseKind
	);
	const findings = await (started?.findings() ?? englishProseFindings(files));
	if (findings.length > 0) showTitle();
	for (const finding of findings) {
		console.error(
			`${colors.red}${sanitizeTerminalField(formatEnglishFinding(finding))}${colors.reset}`
		);
	}
	if (findings.length > 0) {
		fail(`Found ${findings.length} clear non-English prose violation(s).`);
	}
	note(`Scanned ${files.length} files — no clear non-English prose found`);
	run.ledger.ran('english-prose', files.length);
	note('\n');
}
