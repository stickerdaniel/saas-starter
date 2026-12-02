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

/** Lines of a guide whose commands start at the repository root: no cd line before them in their code block, no host Root directory row for their table. */
function rootLines(text: string, isDirectory: (path: string) => boolean): boolean[] {
	const rooted = ROOT_DIRECTORY_ROW.test(text);
	let fenced = false;
	let moved = false;
	return text.split('\n').map((line) => {
		if (FENCE.test(line)) {
			fenced = !fenced;
			moved = false;
			return false;
		}
		const cd = fenced ? /^\s*(?:\$\s*)?cd ([\w./-]+)\s*$/.exec(line) : null;
		if (cd) moved = isDirectory(posix.normalize(cd[1]!));
		if (fenced) return !moved;
		return !(rooted && line.startsWith('|'));
	});
}

/**
 * Rewrites the commands of guides, skills and agent files that leave the root: a root script that
 * moved to a workspace to its owner form, the web app first, and a direct path to the file the
 * move table gives it.
 */
export function rewriteDocumentCommands(run: Run): void {
	const files = new Set(treeFiles(run));
	const isDirectory = (path: string) => [...files].some((file) => file.startsWith(`${path}/`));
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
		const rooted = rootLines(text, isDirectory);
		const next = text
			.split('\n')
			.map((line, index) =>
				rooted[index]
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
					: line
			)
			.join('\n');
		if (next !== text) writeText(run, at, next);
	}
}
