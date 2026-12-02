import { posix } from 'node:path';
import { WORKSPACES, type StarterWorkspace } from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { readText, treeFiles, writeText, type Run } from './run.ts';

const DOCUMENT =
	/^(?:docs\/.*\.md|README\.md|(?:.*\/)?AGENTS\.md|\.(?:agents|claude|codex)\/.*\.md|\.cursor\/.*\.mdc?)$/;
const LINK = /\]\(([^)\s]+)\)/g;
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
			.map((path) => {
				const to = destination(path);
				const rest = path.slice(prefix.length);
				return to?.endsWith(`/${rest}`) ? to.slice(0, -rest.length - 1) : undefined;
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
		const next = text.replace(
			LINK,
			(_whole, link: string) => `](${rewriteLink(run, document, link, destination) ?? link})`
		);
		if (next !== text) writeText(run, at, next);
	}
}

const RUN = /\bbun run ([\w:.-]*\w)(?![\w./-])/g;
const DIRECT = /\bbun (?!run\b)((?:\.\/)?[\w@-][\w./@-]*\.(?:ts|js|mjs|cjs))(?![\w./-])/g;
const ROOT_DIRECTORY_ROW = /^\|\s*Root directory\s*\|/m;
const FENCE = /^\s*```/;
const SPAN = /`([\w.][\w./@-]*(?:\{[\w.,-]+\}[\w./@-]*)?)`/g;
const BRACE = /^(.*)\{([^{}]+)\}(.*)$/;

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
	const span = (whole: string, written: string) => {
		if (!/\/|\.\w+$/.test(written)) return whole;
		const slash = written.endsWith('/') ? '/' : '';
		const path = written.slice(0, written.length - slash.length);
		const brace = BRACE.exec(path);
		if (!brace) {
			const to = moved(path);
			return to === undefined ? whole : `\`${to}${slash}\``;
		}
		const [, head = '', alternatives = '', tail = ''] = brace;
		const heads = new Set(
			alternatives.split(',').map((alternative) => {
				const to = moved(`${head}${alternative}${tail}`);
				return to?.endsWith(`${alternative}${tail}`)
					? to.slice(0, to.length - alternative.length - tail.length)
					: undefined;
			})
		);
		const [to] = heads;
		return heads.size === 1 && to !== undefined
			? `\`${to}{${alternatives}}${tail}${slash}\``
			: whole;
	};
	const rootScripts = run.manifests.get('root')?.scripts ?? {};
	const owners = (script: string) =>
		(['web', ...Object.keys(WORKSPACES)] as StarterWorkspace[]).filter(
			(workspace) =>
				workspace !== 'root' && run.manifests.get(workspace)?.scripts?.[script] !== undefined
		);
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
							.replace(RUN, (whole, script: string) => {
								if (rootScripts[script] !== undefined) return whole;
								const [owner] = owners(script);
								return owner ? `bun run --filter ${WORKSPACES[owner].name} ${script}` : whole;
							})
							.replace(DIRECT, (whole, target: string) => {
								const path = posix.normalize(target);
								if (files.has(path)) return whole;
								const to = run.table.place(path)?.to;
								return to && files.has(to) ? `bun ${to}` : whole;
							})
					: line;
				return SPAN_LINES.has(kind) ? commands.replace(SPAN, span) : commands;
			})
			.join('\n');
		if (next !== text) writeText(run, at, next);
	}
}
