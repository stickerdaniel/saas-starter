import { posix } from 'node:path';
import { readText, writeText, type Run } from './run.ts';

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
