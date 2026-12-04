import { posix } from 'node:path';
import { Lexer, type Token, type Tokens } from 'marked';
import {
	WORKSPACES,
	workspaceAt,
	type StarterWorkspace
} from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { plannedTree } from './plan.ts';
import {
	compareCodeUnits,
	StaleInput,
	writeText,
	writtenTree,
	type Run,
	type TreeView
} from './run.ts';

const DOCUMENT =
	/^(?:docs\/.*\.md|README\.md|(?:.*\/)?AGENTS\.md|\.(?:agents|claude|codex)\/.*\.md|\.cursor\/.*\.mdc?)$/;
const LINK_DEFINITION = /^ {0,3}\[(?:[^\]\\]|\\.)+\]:[ \t]*\n?[ \t]*/;
const OPENING = /^[ \t]*\n?[ \t]*/;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;
const ENCODED = /[[\]() #?%<>]/g;
const NO_LINKS = new Set(['code', 'codespan', 'html']);

const encode = (path: string) =>
	path.replace(ENCODED, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

type Destination = (flat: string) => string | undefined;

function directoryDestination(
	run: Pick<Run, 'flatPaths'>,
	directory: string,
	destination: Destination
) {
	const prefix = `${directory}/`;
	const bases = new Set(
		run.flatPaths
			.filter((path) => path.startsWith(prefix))
			.flatMap((path) => {
				const to = destination(path);
				if (to === undefined) return [];
				const rest = path.slice(prefix.length);
				return [to.endsWith(`/${rest}`) ? to.slice(0, -rest.length - 1) : undefined];
			})
	);
	const [base] = bases;
	return bases.size === 1 ? base : undefined;
}

interface LinkDestination {
	readonly start: number;
	readonly end: number;
	readonly target: string;
	readonly angle: boolean;
}

function destinationAt(text: string, start: number): LinkDestination | undefined {
	if (text[start] === '<') {
		const end = text.slice(start + 1).search(/[<>\n]/) + start + 1;
		return end > start && text[end] === '>'
			? { start, end: end + 1, target: text.slice(start + 1, end), angle: true }
			: undefined;
	}
	let depth = 0;
	let end = start;
	for (; end < text.length; end++) {
		const character = text[end]!;
		const code = character.charCodeAt(0);
		if (character === '\\') end++;
		else if (code <= 0x20 || code === 0x7f) break;
		else if (character === '(') depth++;
		else if (character === ')' && depth-- === 0) break;
	}
	return end > start && depth <= 0
		? { start, end, target: text.slice(start, end), angle: false }
		: undefined;
}

/** The offset in a raw inline link or image where its destination starts, or none for a reference use. */
function inlineDestinationStart(raw: string): number | undefined {
	let depth = 0;
	for (let index = raw.startsWith('!') ? 1 : 0; index < raw.length; index++) {
		const character = raw[index];
		if (character === '\\') index++;
		else if (character === '`') {
			const run = /^`+/.exec(raw.slice(index))![0];
			const close = raw.indexOf(run, index + run.length);
			if (close !== -1) index = close + run.length - 1;
		} else if (character === '[') depth++;
		else if (character === ']' && --depth === 0) {
			if (raw[index + 1] !== '(') return undefined;
			return index + 2 + OPENING.exec(raw.slice(index + 2))![0].length;
		}
	}
	return undefined;
}

const unescaped = (target: string) => target.replace(ESCAPED, '$1');

type LinkToken = Tokens.Link | Tokens.Image | Tokens.Def;

const LINK_TYPES = new Set(['link', 'image', 'def']);
const isLink = (token: Token): token is LinkToken => LINK_TYPES.has(token.type);

/** Where a link, image or definition token puts its destination in its raw text. */
function tokenDestination(token: LinkToken): LinkDestination | 'none' | 'unread' {
	if (token.type === 'def') {
		const opening = LINK_DEFINITION.exec(token.raw);
		const found = opening && destinationAt(token.raw, opening[0].length);
		return found && unescaped(found.target) === token.href ? found : 'unread';
	}
	if (
		token.href === '' ||
		token.raw.startsWith('<') ||
		!token.raw.startsWith(token.type === 'image' ? '![' : '[')
	)
		return 'none';
	const start = inlineDestinationStart(token.raw);
	if (start === undefined) return 'none';
	const found = destinationAt(token.raw, start);
	return found && unescaped(found.target) === token.href ? found : 'unread';
}

export interface UnreadLink {
	readonly start: number;
	readonly href: string;
}

export interface DocumentLinks {
	readonly destinations: readonly LinkDestination[];
	/** The links whose destination the reader cannot place in the text, with the parsed one. */
	readonly unread: readonly UnreadLink[];
}

/**
 * The destinations of the links, images and reference definitions that a CommonMark parse finds.
 * Code blocks, code spans and HTML hold no link. A link whose text the reader cannot place is unread.
 */
export function documentLinks(text: string): DocumentLinks {
	const destinations: LinkDestination[] = [];
	const unread: UnreadLink[] = [];
	let blockStart = 0;
	for (const block of Lexer.lex(text)) {
		const blockEnd = blockStart + block.raw.length;
		let cursor = blockStart;
		let lost = false;
		const visit = (token: Token) => {
			const at = lost ? -1 : text.indexOf(token.raw, cursor);
			const found = at !== -1 && at + token.raw.length <= blockEnd;
			if (!found) lost = true;
			if (isLink(token)) {
				const destination = found ? tokenDestination(token) : 'unread';
				if (destination === 'unread') {
					const near = text.indexOf(token.raw, cursor);
					const start = found ? at : near !== -1 && near < blockEnd ? near : cursor;
					unread.push({ start, href: token.href });
				} else if (destination !== 'none')
					destinations.push({
						...destination,
						start: at + destination.start,
						end: at + destination.end
					});
			}
			if (found) cursor = at;
			if (!NO_LINKS.has(token.type)) for (const child of childTokens(token)) visit(child);
			if (found) cursor = at + token.raw.length;
		};
		visit(block);
		blockStart = blockEnd;
	}
	return { destinations, unread };
}

function childTokens(token: Token): readonly Token[] {
	if (token.type === 'list') return (token as Tokens.List).items;
	if (token.type === 'table') {
		const { header, rows } = token as Tokens.Table;
		return [...header, ...rows.flat()].flatMap((cell) => cell.tokens);
	}
	return 'tokens' in token && Array.isArray(token.tokens) ? token.tokens : [];
}

export function linkDestinations(text: string): LinkDestination[] {
	return [...documentLinks(text).destinations];
}

type Placed = (flat: string) => string | null | undefined;

/** Scheme, authority and path of a URL reference: RFC 3986, appendix B, with the scheme of section 3.1. */
const URL_REFERENCE = /^(?:([A-Za-z][A-Za-z\d+.-]*):)?(?:\/\/[^/?#]*)?([^?#]*)/;

/** The offset in a raw destination of the character at `index` of its unescaped text. */
function rawOffset(raw: string, index: number): number {
	let at = 0;
	for (let read = 0; read < index; read++) at += ESCAPED_AT.test(raw.slice(at, at + 2)) ? 2 : 1;
	return at;
}

const ESCAPED_AT = /^\\[!-/:-@[-`{-~]$/;

const CHARACTER_REFERENCE = /&(?:[A-Za-z][A-Za-z\d]*|#\d{1,7}|#[Xx][\dA-Fa-f]{1,6});/;

const decoded = (text: string) => {
	try {
		return decodeURIComponent(text);
	} catch {
		return undefined;
	}
};

/**
 * Where a link destination, read as CommonMark unescapes it, points after the move. The destination
 * is a URL reference: the move changes its relative path alone and leaves a scheme, an absolute path
 * and an empty path. A network-path reference has an empty or absolute path. A relative destination
 * with a character reference before its query stops: the move does not decode one. The written path
 * percent-encodes the characters of a file name that a URL reads as syntax.
 */
export function placeDestination(
	run: Pick<Run, 'flatPaths'>,
	document: string,
	href: string,
	placed: Placed
): { readonly path: string; readonly length: number } | { readonly stop: string } | undefined {
	const [, scheme, path = ''] = URL_REFERENCE.exec(href)!;
	if (scheme !== undefined || path === '' || path.startsWith('/')) return undefined;
	if (CHARACTER_REFERENCE.test(href.split('?', 1)[0]!))
		return {
			stop: `${href}, whose character reference CommonMark decodes before the path is read`
		};
	if (path.includes('\\')) {
		const readings = [path, path.replaceAll('\\', '/')].map((reading) =>
			placeDestination(run, document, reading.replaceAll('\\', '%5C'), placed)
		);
		return readings.every((reading) => reading === undefined)
			? undefined
			: { stop: `${path}, whose backslash a browser reads as a slash` };
	}
	const written = decoded(path);
	if (written === undefined) return undefined;
	const flat = posix.join(posix.dirname(document), written).replace(/\/$/, '');
	if (flat.startsWith('..')) return undefined;
	const destination: Destination = (candidate) => placed(candidate) ?? undefined;
	const inside = run.flatPaths.filter((candidate) => candidate.startsWith(`${flat}/`));
	let moved: string | undefined;
	if (run.flatPaths.includes(flat)) {
		const to = placed(flat);
		if (to === null) return { stop: `${flat}, which the move deletes` };
		moved = to;
	} else if (inside.length) {
		if (inside.every((candidate) => placed(candidate) === null))
			return { stop: `${flat}/, which the move deletes` };
		moved = directoryDestination(run, flat, destination);
		if (moved === undefined) return { stop: `${flat}/, which the move splits` };
	}
	const from = destination(document);
	if (moved === undefined || from === undefined) return undefined;
	const relative = posix.relative(posix.dirname(from), moved) || '.';
	if (relative === posix.normalize(written).replace(/(.)\/$/, '$1')) return undefined;
	const directory = /(?:^|\/)\.{0,2}$/.test(path) ? '/' : '';
	return { path: `${encode(relative)}${directory}`, length: path.length };
}

/** The raw destination with its path pointed at the moved file, its query and fragment kept. */
export function rewriteLink(
	run: Pick<Run, 'flatPaths'>,
	document: string,
	raw: string,
	placed: Placed
): { readonly to: string } | { readonly stop: string } | undefined {
	const image = placeDestination(run, document, unescaped(raw), placed);
	if (image === undefined || 'stop' in image) return image;
	return { to: `${image.path}${raw.slice(rawOffset(raw, image.length))}` };
}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

const placedBy =
	(run: Run): Placed =>
	(flat) =>
		run.table.place(flat)?.to;

/** The text with each link that the move touches rewritten, and the links it cannot rewrite. */
function documentLinkImage(
	run: Run,
	document: string,
	text: string
): { readonly text: string; readonly problems: readonly string[] } {
	const placed = placedBy(run);
	const { destinations, unread } = documentLinks(text);
	const problems = unread.flatMap(({ start, href }) =>
		placeDestination(run, document, href, placed) === undefined
			? []
			: [
					`${document}:${lineOf(text, start)}: the link ${href} sits where the reader cannot place it in the text; bind the link in scripts/layout/path-literals.ts`
				]
	);
	let next = text;
	for (const found of destinations.toReversed()) {
		const image = rewriteLink(run, document, found.target, placed);
		if (image === undefined) continue;
		if ('stop' in image) {
			const link = found.angle ? `<${found.target}>` : found.target;
			problems.push(
				`${document}:${lineOf(text, found.start)}: the link ${link} names ${image.stop}; bind the link in scripts/layout/path-literals.ts`
			);
			continue;
		}
		const written = found.angle ? `<${image.to}>` : image.to;
		next = `${next.slice(0, found.start)}${written}${next.slice(found.end)}`;
	}
	return { text: next, problems };
}

const documents = (run: Run) => run.flatPaths.filter((path) => DOCUMENT.test(path));

const RUN = /\bbun run ([\w:.-]*\w)(?![\w./-])/g;
const DIRECT = /\bbun (?!run\b)((?:\.\/)?[\w@-][\w./@-]*\.(?:ts|js|mjs|cjs))(?![\w./-])/g;
const ROOT_DIRECTORY_ROW = /^\|\s*Root directory\s*\|/m;
const FENCE = /^\s*```/;
const SPAN = /`([\w.][\w./@*?()[\]-]*(?:\{[\w.,-]+\}[\w./@*?()[\]-]*)?)`/g;
const EXTENSIONS = ['', '.ts', '.svelte.ts', '.js', '.svelte', '/index.ts'];
const BRACE = /^(.*)\{([^{}]+)\}(.*)$/;
const TEST_ARGUMENT = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const ARGUMENTS_END = /`|&&|;|\|/;

type LineKind = 'fence' | 'code' | 'moved code' | 'prose' | 'hosted table';

function lineKinds(text: string, isDirectory: (path: string) => boolean): LineKind[] {
	const hosted = ROOT_DIRECTORY_ROW.test(text);
	let fenced = false;
	let moved = false;
	return text.split('\n').map((line) => {
		if (FENCE.test(line)) {
			fenced = !fenced;
			moved = false;
			return 'fence';
		}
		const cd = fenced ? /^\s*(?:\$\s*)?cd ([\w./-]+)\s*$/.exec(line) : null;
		if (cd) moved = isDirectory(posix.normalize(cd[1]!));
		const inline = fenced ? /^\s*(?:\$\s*)?cd ([\w./-]+) && /.exec(line) : null;
		if (inline && isDirectory(posix.normalize(inline[1]!))) return 'moved code';
		if (fenced) return moved ? 'moved code' : 'code';
		return hosted && line.startsWith('|') ? 'hosted table' : 'prose';
	});
}

const COMMAND_LINES = new Set<LineKind>(['code', 'prose']);
const SPAN_LINES = new Set<LineKind>(['prose', 'hosted table']);

type Image = { readonly text: string; readonly problems: readonly string[] };

function referenceImager(
	run: Run,
	tree: TreeView
): (document: string, at: string, text: string) => Image {
	const files = new Set(tree.files);
	const directories = new Set(
		[...files].flatMap((file) =>
			file
				.split('/')
				.slice(0, -1)
				.map((_part, index, parts) => parts.slice(0, index + 1).join('/'))
		)
	);
	const isDirectory = (path: string) => directories.has(path);
	const destination: Destination = (flat) => run.table.place(flat)?.to ?? undefined;
	const moved = (path: string) => {
		if (files.has(path) || isDirectory(path)) return undefined;
		if (!run.flatPaths.includes(path)) return directoryDestination(run, path, destination);
		const to = destination(path);
		return to !== undefined && files.has(to) ? to : undefined;
	};
	const flatFiles = new Set(run.flatPaths);
	const isFlatDirectory = (path: string) =>
		run.flatPaths.some((file) => file.startsWith(`${path}/`));
	const image = (
		path: string,
		within: string
	): { readonly to?: string; readonly flat: boolean } => {
		if (files.has(path) || isDirectory(path)) return { flat: false };
		const local = `${within}${path.replace(/[*?].*$/, '')}`.replace(/\/$/, '');
		const unmapped = { flat: !(within && (files.has(local) || isDirectory(local))) };
		const glob = path.search(/[*?]/);
		if (glob !== -1) {
			const cut = path.lastIndexOf('/', glob);
			const directory = path.slice(0, cut);
			if (cut === -1 || isDirectory(directory) || !isFlatDirectory(directory))
				return { flat: false };
			const base = directoryDestination(run, directory, destination);
			return base === undefined ? unmapped : { to: base + path.slice(cut), flat: true };
		}
		for (const suffix of EXTENSIONS) {
			const named = path + suffix;
			if (!flatFiles.has(named) && !(suffix === '' && isFlatDirectory(path))) continue;
			const to = moved(named);
			return to?.endsWith(suffix)
				? { to: to.slice(0, to.length - suffix.length), flat: true }
				: unmapped;
		}
		return { flat: false };
	};
	const spanAt =
		(problems: string[], where: string, within: string) => (whole: string, written: string) => {
			if (!/\/|\.\w+$/.test(written)) return whole;
			const slash = written.endsWith('/') ? '/' : '';
			const path = written.slice(0, written.length - slash.length);
			const brace = BRACE.exec(path);
			const refuse = () => {
				problems.push(
					`${where}: \`${written}\` names a flat path that the move splits or deletes; bind the reference in scripts/layout/path-literals.ts`
				);
				return whole;
			};
			if (!brace) {
				const { to, flat } = image(path, within);
				if (to !== undefined) return `\`${to}${slash}\``;
				return flat ? refuse() : whole;
			}
			const [, head = '', alternatives = '', tail = ''] = brace;
			const images = alternatives.split(',').map((alternative) => {
				const { to, flat } = image(`${head}${alternative}${tail}`, within);
				return {
					flat,
					head: to?.endsWith(`${alternative}${tail}`)
						? to.slice(0, to.length - alternative.length - tail.length)
						: undefined
				};
			});
			if (!images.some(({ flat }) => flat)) return whole;
			const heads = new Set(images.map(({ head: moved }) => moved));
			const [to] = heads;
			return heads.size === 1 && to !== undefined
				? `\`${to}{${alternatives}}${tail}${slash}\``
				: refuse();
		};
	const scripts = (workspace: StarterWorkspace): Record<string, string> => {
		const path = `${WORKSPACES[workspace].root}package.json`;
		return files.has(path) ? (JSON.parse(tree.text(path)).scripts ?? {}) : {};
	};
	const rootScripts = scripts('root');
	const owners = (script: string) =>
		(['web', ...Object.keys(WORKSPACES)] as StarterWorkspace[]).filter(
			(workspace) => workspace !== 'root' && scripts(workspace)[script] !== undefined
		);
	const testOwner = (argument: string): StarterWorkspace | undefined => {
		const flat = run.flatPaths.filter((path) => path === argument || path.endsWith(`/${argument}`));
		const images = new Set(flat.flatMap((path) => destination(path) ?? []).map(workspaceAt));
		const [owner] = images;
		return images.size === 1 ? owner : undefined;
	};
	return (document, at, text) => {
		const problems: string[] = [];
		const kinds = lineKinds(text, isDirectory);
		const next = text
			.split('\n')
			.map((line, index) => {
				const kind = kinds[index] ?? 'fence';
				const commands = COMMAND_LINES.has(kind)
					? line
							.replace(RUN, (whole, script: string, offset: number) => {
								if (script.startsWith('-')) return whole;
								const chosen: StarterWorkspace | undefined =
									rootScripts[script] !== undefined ? 'root' : owners(script)[0];
								const rest = line.slice(offset + whole.length);
								const end = rest.search(ARGUMENTS_END);
								for (const argument of (end === -1 ? rest : rest.slice(0, end)).split(/\s+/)) {
									if (!TEST_ARGUMENT.test(argument)) continue;
									const owner = testOwner(argument.replace(/^\.\//, ''));
									if (owner !== undefined && owner !== chosen)
										problems.push(
											`${document}:${index + 1}: bun run ${script} names ${argument}, a test of ${owner}, and runs in ${chosen ?? 'no workspace'}; bind the command in scripts/layout/path-literals.ts`
										);
								}
								if (chosen === undefined || chosen === 'root') return whole;
								return `bun run --filter ${WORKSPACES[chosen].name} ${script}`;
							})
							.replace(DIRECT, (whole, target: string) => {
								const path = posix.normalize(target);
								if (files.has(path)) return whole;
								const to = run.table.place(path)?.to;
								return to && files.has(to) ? `bun ${to}` : whole;
							})
					: line;
				return SPAN_LINES.has(kind)
					? commands.replace(
							SPAN,
							spanAt(problems, `${document}:${index + 1}`, WORKSPACES[workspaceAt(at)].root)
						)
					: commands;
			})
			.join('\n');
		return { text: next, problems };
	};
}

/** Each document of the tree with its links and references moved, and what the move cannot rewrite. */
export function documentImages(
	run: Run,
	tree: TreeView
): { readonly problems: readonly string[]; readonly writes: ReadonlyMap<string, string> } {
	const references = referenceImager(run, tree);
	const problems: string[] = [];
	const writes = new Map<string, string>();
	for (const document of documents(run)) {
		const at = run.table.place(document)?.to;
		if (!at) continue;
		const text = tree.text(at);
		const linked = documentLinkImage(run, document, text);
		const referenced = references(document, at, linked.text);
		problems.push(...linked.problems, ...referenced.problems);
		if (referenced.text !== text) writes.set(at, referenced.text);
	}
	return { problems: problems.sort(compareCodeUnits), writes };
}

const stopOn = (problems: readonly string[]) => {
	if (problems.length) throw new StaleInput(problems.join('\n'));
};

/** Stops on a link or reference the move cannot rewrite, read from the planned tree. */
export function verifyDocuments(run: Run): void {
	stopOn(documentImages(run, plannedTree(run)).problems);
}

export function rewriteDocuments(run: Run): void {
	const { problems, writes } = documentImages(run, writtenTree(run));
	stopOn(problems);
	for (const [path, text] of writes) writeText(run, path, text);
}
