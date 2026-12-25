import { existsSync } from 'fs';
import path from 'path';
import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { sanitizeTerminalField } from '../terminal-output';
import { CONFIG } from './config';
import type { CheckLayout, OwnerChecks } from './layout';
import { REPO_ROOT, toPosix } from './paths';
import { colors, note, printHeader, showTitle } from './report';
import type { CheckRun } from './run';

/**
 * A middle dot or em dash, written as the character or in a form JSON.parse or the
 * browser decodes into it: a JSON escape preceded by an even run of backslashes, an
 * HTML5 named reference with its exact spelling (only the legacy `&middot` may drop
 * its semicolon), or a numeric reference with or without its semicolon.
 */
const MIDDLE_DOT_OR_EM_DASH =
	/[\u00B7\u2014]|(?<!\\)(?:\\\\)*\\u(?:00[bB]7|2014)|&(?:middot;?|centerdot;|CenterDot;|mdash;)|&#0*(?:183|8212)(?![0-9])|&#[xX]0*(?:[bB]7|2014)(?![0-9a-fA-F])/u;

/** Markup that never renders as text: comments, and script and style elements. */
const UNRENDERED_MARKUP = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi;

/**
 * The 1-based lines of a shipped text file that render a middle dot or em dash. The
 * template bans both from everything the app ships; ESLint's
 * local/no-middle-dot-or-em-dash covers code, and this covers the shipped text
 * each owner of the CheckLayout names. In HTML and SVG, comments, scripts and styles are blanked
 * first, line breaks kept, the way ESLint leaves comments and `<style>` alone.
 * Markdown keeps them, since a code span that shows `<script>` renders its text.
 */
export function middleDotOrEmDashLines(file: string, text: string): number[] {
	const rendered = /\.(?:html|svg)$/.test(file)
		? text.replace(UNRENDERED_MARKUP, (region) => region.replace(/[^\n]/g, ' '))
		: text;
	return rendered
		.split('\n')
		.flatMap((line, index) => (MIDDLE_DOT_OR_EM_DASH.test(line) ? [index + 1] : []));
}

/**
 * The candidates of a full banned-pattern scan, repository-relative: the files below every
 * source directory and every shipped-text directory of an owner, and each file a shipped-text
 * rule names.
 */
function bannedPatternScanSet<O extends Owner>(layout: CheckLayout<O>): string[] {
	const directories = new Set<string>();
	const files = new Set<string>();
	for (const checks of Object.values<OwnerChecks>(layout.owners)) {
		for (const source of checks.sources ?? []) directories.add(checks.directory + source);
		for (const rule of checks.shippedText ?? []) {
			if ('file' in rule) files.add(checks.directory + rule.file);
			else directories.add(checks.directory + rule.under);
		}
	}
	const outermost = [...directories]
		.filter(
			(directory) =>
				![...directories].some((other) => other !== directory && directory.startsWith(other))
		)
		.sort();
	const scanned = outermost.flatMap((directory) => {
		const cwd = path.join(REPO_ROOT, directory);
		if (!existsSync(cwd)) return [];
		return [
			...new Bun.Glob('**/*.{svelte,ts,json,md,txt,svg,webmanifest,html}').scanSync({ cwd })
		].map((file) => directory + toPosix(file));
	});
	const named = [...files].filter(
		(file) =>
			!outermost.some((directory) => file.startsWith(directory)) &&
			existsSync(path.join(REPO_ROOT, file))
	);
	return [...scanned, ...named];
}

/** The code patterns of one source line, each with the reason it is banned. */
export function codePatternViolations(location: string, line: string): string[] {
	const violations: string[] = [];
	if (CONFIG.bannedPatterns.deprecated.test(line)) {
		violations.push(`${location}: deprecated token: ${line.trim()}`);
	}
	if (CONFIG.bannedPatterns.bareAnimateSpin.test(line)) {
		violations.push(
			`${location}: bare animate-spin (use motion-safe:animate-spin): ${line.trim()}`
		);
	}
	if (CONFIG.bannedPatterns.staticSentryImport.test(line)) {
		violations.push(
			`${location}: static @sentry/sveltekit import (lazy-load via #lib/monitoring/sentry; import type is allowed): ${line.trim()}`
		);
	}
	if (CONFIG.bannedPatterns.execSync.test(line)) {
		violations.push(
			`${location}: execSync (use spawn-style argument arrays, see runCommand in scripts/process/command-runner.ts): ${line.trim()}`
		);
	}
	if (CONFIG.bannedPatterns.ungatedTolgeeApiKey.test(line)) {
		violations.push(
			`${location}: ungated Tolgee apiKey (gate behind import.meta.env.DEV so it is stripped from production/preview bundles): ${line.trim()}`
		);
	}
	return violations;
}

export async function checkBannedPatterns<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const { routes, isShippedText } = run.routed;
	printHeader(run.step++, 'Banned patterns');
	const filesToScan = run.scopedMode
		? run.ledger.filesFor('banned-patterns')
		: bannedPatternScanSet(run.layout).filter(routes['banned-patterns']);

	const violations: string[] = [];
	for (const file of filesToScan) {
		const content = Bun.file(path.resolve(REPO_ROOT, file));
		const text = await content.text();
		const lines = text.split('\n');
		if (isShippedText(file)) {
			for (const line of middleDotOrEmDashLines(file, text)) {
				violations.push(
					`${file}:${line}: middle dot or em dash in shipped text (use a comma, colon, line break or spacing): ${lines[line - 1]!.trim()}`
				);
			}
			continue;
		}
		for (let i = 0; i < lines.length; i++) {
			violations.push(...codePatternViolations(`${file}:${i + 1}`, lines[i]!));
		}
	}

	if (violations.length > 0) {
		showTitle();
		console.error(`${colors.red}Found ${violations.length} banned pattern(s):${colors.reset}`);
		for (const violation of violations) {
			console.error(`  ${sanitizeTerminalField(violation)}`);
		}
		process.exit(1);
	}
	note(`Scanned ${filesToScan.length} files — no banned patterns found`);
	run.ledger.ran('banned-patterns', filesToScan.length);
	note('\n');
}
