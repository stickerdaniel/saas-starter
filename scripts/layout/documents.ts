import { posix } from 'node:path';
import {
	WORKSPACES,
	workspaceAt,
	type StarterWorkspace
} from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { readText, StaleInput, treeFiles, writeText, type Run } from './run.ts';

const DOCUMENT =
	/^(?:docs\/.*\.md|README\.md|(?:.*\/)?AGENTS\.md|\.(?:agents|claude|codex)\/.*\.md|\.cursor\/.*\.mdc?)$/;
const LINK = /\]\(([^)\s]+)\)/g;
const LINK_DEFINITION = /^(\s{0,3}\[[^\]]+\]:\s*)(\S+)/gm;
const EXTERNAL = /^(?:[a-z][\w+.-]*:|#|\/)/i;
const ENCODED = /[[\]() ]/g;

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

export function rewriteLink(
	run: Pick<Run, 'flatPaths'>,
	document: string,
	link: string,
	destination: Destination
): string | undefined {
	if (EXTERNAL.test(link)) return undefined;
	const [target = '', anchor] = link.split(/(?=#)/);
	const flat = posix.normalize(posix.join(posix.dirname(document), decodeURIComponent(target)));
	if (flat.startsWith('..')) return undefined;
	const isDirectory = target.endsWith('/');
	const moved = isDirectory
		? directoryDestination(run, flat.replace(/\/$/, ''), destination)
		: run.flatPaths.includes(flat)
			? destination(flat)
			: undefined;
	const from = destination(document);
	if (moved === undefined || from === undefined) return undefined;
	const relative = posix.relative(posix.dirname(from), moved) || '.';
	const next = `${encode(relative)}${isDirectory ? '/' : ''}${anchor ?? ''}`;
	return next === link ? undefined : next;
}

export function rewriteDocumentLinks(run: Run): void {
	const destination: Destination = (flat) => run.table.place(flat)?.to ?? undefined;
	for (const document of run.flatPaths.filter((path) => DOCUMENT.test(path))) {
		const at = destination(document);
		if (at === undefined) continue;
		const text = readText(run, at);
		const next = text
			.replace(
				LINK,
				(_whole, link: string) => `](${rewriteLink(run, document, link, destination) ?? link})`
			)
			.replace(
				LINK_DEFINITION,
				(_whole, label: string, link: string) =>
					`${label}${rewriteLink(run, document, link, destination) ?? link}`
			);
		if (next !== text) writeText(run, at, next);
	}
}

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

export function rewriteDocumentReferences(run: Run): void {
	const files = new Set(treeFiles(run));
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
	const rootScripts = run.manifests.get('root')?.scripts ?? {};
	const owners = (script: string) =>
		(['web', ...Object.keys(WORKSPACES)] as StarterWorkspace[]).filter(
			(workspace) =>
				workspace !== 'root' && run.manifests.get(workspace)?.scripts?.[script] !== undefined
		);
	const testOwner = (argument: string): StarterWorkspace | undefined => {
		const flat = run.flatPaths.filter((path) => path === argument || path.endsWith(`/${argument}`));
		const images = new Set(flat.flatMap((path) => destination(path) ?? []).map(workspaceAt));
		const [owner] = images;
		return images.size === 1 ? owner : undefined;
	};
	const problems: string[] = [];
	const writes: Array<[path: string, text: string]> = [];
	for (const document of run.flatPaths.filter((path) => DOCUMENT.test(path))) {
		const at = run.table.place(document)?.to;
		if (!at) continue;
		const text = readText(run, at);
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
		if (next !== text) writes.push([at, next]);
	}
	if (problems.length) throw new StaleInput(problems.join('\n'));
	for (const [path, text] of writes) writeText(run, path, text);
}
