import postcss from 'postcss';
import { parse as parseSvelte } from 'svelte/compiler';
import svelteParser from 'svelte-eslint-parser';
import * as ts from 'typescript';
import * as typescriptParser from '@typescript-eslint/parser';
import { SUPPORTED_LANGUAGE_CODES } from '../../apps/web/src/lib/i18n/language-codes.generated.js';
import { classifyEnglish, splitTextWindows, type TextWindow } from './classifier';
import { withoutCodeBlocks } from './markdown';
import { required } from '../../packages/tooling/src/required';

export interface EnglishFinding {
	label: string;
	line: number;
	language: string;
	topScore: number;
	englishScore: number | null;
}

export type ProseKind = 'markdown' | 'text' | 'source' | 'json' | 'english-locale';

/** A locale catalog of the product: the English source catalog or a target-language one. */
export type LocaleCatalog = 'english' | 'target';

interface SourceComment {
	kind: 'line' | 'block';
	start: number;
	end: number;
}

const GENERATED_PR_METADATA_BUNDLE = 'scripts/english-policy/pr-metadata.bundle.mjs';
const VERBATIM_LICENSE_TEXTS = 'apps/web/third-party-notices/';
const LOCALE_LABELS = new Set(SUPPORTED_LANGUAGE_CODES.filter((code) => code !== 'en'));

/** The catalog of a supported language code, or `undefined` for any other name. */
export function localeCatalogOf(code: string): LocaleCatalog | undefined {
	if (code === 'en') return 'english';
	return LOCALE_LABELS.has(code) ? 'target' : undefined;
}

export function normalizePolicyIdentity(file: string): string {
	return file.replace(/\\/g, '/').replace(/^\.\/+/, '');
}

function localeLabelledQuotation(line: string): boolean {
	const match = line.match(
		/^\s*(?:[-*]\s+)?(?:\*\*)?([a-z]{2}(?:-[A-Z]{2})?)(?:\*\*)?\s*:\s*(?:"[^"\n]+"|'[^'\n]+'|“[^”\n]+”)\s*$/u
	);
	return match !== null && LOCALE_LABELS.has(match[1]!);
}

function markdownBlocks(text: string): TextWindow[] {
	const lines = withoutCodeBlocks(text).split('\n');
	const blocks: TextWindow[] = [];
	let block: string[] = [];
	let blockLine = 1;

	const flush = (): void => {
		if (block.length === 0) return;
		blocks.push(...splitTextWindows(block.join('\n'), blockLine));
		block = [];
	};

	for (let index = 0; index < lines.length; index++) {
		const raw = lines[index]!;
		const tableRow = /^\s*\|/u.test(raw);
		if (tableRow) flush();
		if (localeLabelledQuotation(raw)) {
			flush();
			continue;
		}

		const cleaned = raw
			.replace(/<!--|-->/g, ' ')
			.replace(/`[^`\r\n]+`/g, ' ')
			.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
			.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
			.replace(/<[^>]+>/g, ' ')
			.replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
			.trim();
		if (cleaned === '') {
			flush();
			continue;
		}
		if (block.length === 0) blockLine = index + 1;
		block.push(cleaned);
		if (tableRow) flush();
	}
	flush();
	return blocks;
}

function cleanComment(comment: string): string {
	return comment
		.replace(/^\/\//, '')
		.replace(/^\/\*/, '')
		.replace(/\*\/$/, '')
		.replace(/^<!--/, '')
		.replace(/-->$/, '')
		.split('\n')
		.map((line) => line.replace(/^\s*\*?\s?/, ''))
		.join('\n')
		.trimEnd();
}

function lineAtOffset(text: string, offset: number): number {
	return (text.slice(0, offset).match(/\n/g)?.length ?? 0) + 1;
}

function addCommentRange(
	comments: Map<string, SourceComment>,
	kind: SourceComment['kind'],
	start: number,
	end: number
): void {
	if (start < 0 || end <= start) return;
	comments.set(`${start}:${end}`, { kind, start, end });
}

function addTypeScriptCommentRanges(
	comments: Map<string, SourceComment>,
	text: string,
	position: number,
	trailing: boolean
): void {
	const ranges = trailing
		? ts.getTrailingCommentRanges(text, position)
		: ts.getLeadingCommentRanges(text, position);
	for (const range of ranges ?? []) {
		addCommentRange(
			comments,
			range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? 'line' : 'block',
			range.pos,
			range.end
		);
	}
}

function scriptKind(file: string): ts.ScriptKind {
	const extension = normalizePolicyIdentity(file).toLowerCase();
	if (extension.endsWith('.jsx')) return ts.ScriptKind.JSX;
	if (extension.endsWith('.tsx')) return ts.ScriptKind.TSX;
	if (extension.endsWith('.js') || extension.endsWith('.mjs') || extension.endsWith('.cjs')) {
		return ts.ScriptKind.JS;
	}
	return ts.ScriptKind.TS;
}

function typeScriptComments(file: string, text: string): SourceComment[] {
	const comments = new Map<string, SourceComment>();
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKind(file));

	const visit = (node: ts.Node): void => {
		addTypeScriptCommentRanges(comments, text, node.getFullStart(), false);
		addTypeScriptCommentRanges(comments, text, node.getEnd(), true);
		for (const child of node.getChildren(source)) visit(child);
	};
	visit(source);
	return [...comments.values()];
}

function markupComments(value: unknown, comments: Map<string, SourceComment>): void {
	if (Array.isArray(value)) {
		for (const item of value) markupComments(item, comments);
		return;
	}
	if (typeof value !== 'object' || value === null) return;
	const node = value as Record<string, unknown>;
	if (node.type === 'Comment' && typeof node.start === 'number' && typeof node.end === 'number') {
		addCommentRange(comments, 'block', node.start, node.end);
		return;
	}
	for (const child of Object.values(node)) markupComments(child, comments);
}

/**
 * The `<style>` comments svelte-eslint-parser's style context walks, at the ranges its
 * `styleNodeRange` gives them, which end one past the comment. Plain CSS is parsed here
 * with the same PostCSS; another `lang` takes svelte-eslint-parser's own path.
 */
function addStyleComments(
	comments: Map<string, SourceComment>,
	file: string,
	text: string,
	style: NonNullable<ReturnType<typeof parseSvelte>['css']>
): void {
	let lang = 'css';
	for (const attribute of style.attributes) {
		if (attribute.type !== 'Attribute' || attribute.name !== 'lang') continue;
		const [first] = Array.isArray(attribute.value) ? attribute.value : [];
		// svelte-eslint-parser compares the attribute as written, before entities are decoded.
		if (first?.type === 'Text' && first.raw !== '') lang = first.raw;
	}
	if (lang !== 'css' && lang !== 'postcss') {
		addParserStyleComments(comments, file, text);
		return;
	}
	let sourceAst: postcss.Root;
	try {
		sourceAst = postcss.parse(style.content.styles, { from: file });
	} catch {
		return;
	}
	sourceAst.walkComments((comment) => {
		const start = comment.source?.start?.offset;
		const end = comment.source?.end?.offset;
		if (start === undefined || end === undefined) return;
		addCommentRange(comments, 'block', style.content.start + start, style.content.start + end + 1);
	});
}

function addParserStyleComments(
	comments: Map<string, SourceComment>,
	file: string,
	text: string
): void {
	const parsed = svelteParser.parseForESLint(text, {
		comment: true,
		filePath: file,
		loc: true,
		parser: typescriptParser,
		range: true,
		tokens: true
	});
	const { services } = parsed;
	if (!services.isSvelte) throw new Error(`svelte-eslint-parser read ${file} as a script module`);
	const styleContext = services.getStyleContext();
	if (styleContext.status === 'success') {
		styleContext.sourceAst.walkComments((comment) => {
			const [start, end] = services.styleNodeRange(comment);
			if (start !== undefined && end !== undefined) addCommentRange(comments, 'block', start, end);
		});
	}
}

function svelteComments(file: string, text: string): SourceComment[] {
	const comments = new Map<string, SourceComment>();
	const root = parseSvelte(text, { filename: file, modern: true });
	for (const comment of root.comments) {
		addCommentRange(
			comments,
			comment.type === 'Line' ? 'line' : 'block',
			comment.start,
			comment.end
		);
	}
	markupComments(root.fragment, comments);

	if (root.css) addStyleComments(comments, file, text, root.css);
	return [...comments.values()];
}

function sourceCommentWindows(file: string, text: string): TextWindow[] {
	const ranges = (
		file.toLowerCase().endsWith('.svelte')
			? svelteComments(file, text)
			: typeScriptComments(file, text)
	).sort((left, right) => left.start - right.start || left.end - right.end);
	const windows: TextWindow[] = [];
	let lineGroup: SourceComment[] = [];

	const flushLineGroup = (): void => {
		if (lineGroup.length === 0) return;
		// One comment line per source line keeps wrapped clauses on their own line.
		const comment = lineGroup
			.map((range) => cleanComment(text.slice(range.start, range.end)))
			.join('\n');
		if (comment.trim() !== '') {
			windows.push(...splitTextWindows(comment, lineAtOffset(text, lineGroup[0]!.start)));
		}
		lineGroup = [];
	};

	for (const range of ranges) {
		if (range.kind === 'block') {
			flushLineGroup();
			// Leading blank lines stay so the comment text starts on the opening line.
			const comment = cleanComment(text.slice(range.start, range.end));
			if (comment.trim() !== '')
				windows.push(...splitTextWindows(comment, lineAtOffset(text, range.start)));
			continue;
		}

		const previous = lineGroup.at(-1);
		if (
			previous !== undefined &&
			!/^[ \t]*\r?\n[ \t]*$/u.test(text.slice(previous.end, range.start))
		) {
			flushLineGroup();
		}
		lineGroup.push(range);
	}
	flushLineGroup();
	return windows;
}

function propertyName(node: ts.PropertyName): string | null {
	if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
	return null;
}

function jsonStrings(text: string, label: string, allLeaves: boolean): TextWindow[] {
	const source: ts.JsonSourceFile & { readonly parseDiagnostics?: readonly ts.Diagnostic[] } =
		ts.parseJsonText(label, text);
	if (required(source.parseDiagnostics, 'TypeScript JSON parse diagnostics').length > 0) {
		throw new Error(`Cannot parse ${label} as JSON/JSONC.`);
	}
	const statement = source.statements[0];
	if (!statement || !ts.isExpressionStatement(statement)) return [];
	const strings: TextWindow[] = [];

	const add = (node: ts.StringLiteralLike): void => {
		const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
		strings.push(...splitTextWindows(node.text, line));
	};
	const visitValue = (node: ts.Expression): void => {
		if (ts.isStringLiteralLike(node)) {
			if (allLeaves) add(node);
			return;
		}
		if (ts.isArrayLiteralExpression(node)) {
			for (const element of node.elements) {
				if (ts.isExpression(element)) visitValue(element);
			}
			return;
		}
		if (!ts.isObjectLiteralExpression(node)) return;
		for (const property of node.properties) {
			if (!ts.isPropertyAssignment(property)) continue;
			const name = propertyName(property.name);
			if (name === 'description' && ts.isStringLiteralLike(property.initializer)) {
				add(property.initializer);
				continue;
			}
			visitValue(property.initializer);
		}
	};
	visitValue(statement.expression);
	return strings;
}

export function isJavaScriptSourceFile(file: string): boolean {
	return /\.(?:[cm]?[jt]s|[jt]sx|svelte)$/iu.test(normalizePolicyIdentity(file));
}

/** Whether the policy reads `file`, given the locale catalog the file is, if any. */
export function isEnglishPolicyFile(file: string, catalog: LocaleCatalog | undefined): boolean {
	const identity = normalizePolicyIdentity(file);
	if (
		identity === GENERATED_PR_METADATA_BUNDLE ||
		identity.startsWith(VERBATIM_LICENSE_TEXTS) ||
		catalog === 'target'
	) {
		return false;
	}
	if (catalog === 'english') return true;
	return /\.(?:md|markdown|txt|json|jsonc)$/iu.test(identity) || isJavaScriptSourceFile(identity);
}

export function proseKindForFile(
	file: string,
	catalog: LocaleCatalog | undefined
): ProseKind | null {
	const identity = normalizePolicyIdentity(file);
	if (!isEnglishPolicyFile(identity, catalog)) return null;
	if (catalog === 'english') return 'english-locale';
	if (/\.(?:md|markdown)$/iu.test(identity)) return 'markdown';
	if (/\.txt$/iu.test(identity)) return 'text';
	if (isJavaScriptSourceFile(identity)) return 'source';
	if (/\.(?:json|jsonc)$/iu.test(identity)) return 'json';
	return null;
}

export function proseWindows(file: string, text: string, kind: ProseKind): TextWindow[] {
	if (kind === 'markdown') return markdownBlocks(text);
	if (kind === 'text') return splitTextWindows(text);
	if (kind === 'source') return sourceCommentWindows(file, text);
	return jsonStrings(text, file, kind === 'english-locale');
}

export function checkEnglishText(label: string, text: string, kind: ProseKind): EnglishFinding[] {
	const findings: EnglishFinding[] = [];
	for (const window of proseWindows(label, text, kind)) {
		const classification = classifyEnglish(window.text);
		if (classification.outcome !== 'violation') continue;
		findings.push({
			label,
			line: window.line,
			language: classification.language,
			topScore: classification.topScore,
			englishScore: classification.englishScore
		});
	}
	return findings;
}

export function formatEnglishFinding(finding: EnglishFinding): string {
	const english = finding.englishScore === null ? 'unavailable' : finding.englishScore.toFixed(3);
	return `${finding.label}:${finding.line}: clear non-English prose (${finding.language}; top score ${finding.topScore.toFixed(3)}; English score ${english})`;
}
