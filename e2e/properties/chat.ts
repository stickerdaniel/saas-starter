import { always, next, type Formula } from '@antithesishq/bombadil';
import { extract } from '@antithesishq/bombadil/browser';
import { showsEveryFile } from './seed.ts';

export {
	noUncaughtExceptions,
	noUnhandledPromiseRejections
} from '@antithesishq/bombadil/browser/defaults/properties';

const reportedClientErrors = extract((state) =>
	state.console
		.filter((entry) => entry.level === 'error' && entry.args[0] === 'Client error:')
		.map((entry) => entry.args.slice(1).map(String).join(' '))
);

export const noReportedClientErrors: Formula = always(
	() => reportedClientErrors.current.length === 0
);

const place = extract((state) => {
	const { pathname, search } = state.window.location;
	return {
		path: pathname,
		open: new URLSearchParams(search).get('support') === 'open',
		document: state.window.performance.timeOrigin
	};
});

const composers = extract((state) =>
	Array.from(
		state.document.querySelectorAll<HTMLTextAreaElement>(
			'textarea[data-testid="chat-input-textarea"]'
		),
		(field) => ({
			thread: field.dataset.threadId ?? null,
			draft: field.value,
			files: Array.from(
				field
					.closest('[role="presentation"]')
					?.querySelectorAll('[data-testid="attachment-chip"]') ?? [],
				(chip) => chip.querySelector('.flex-col > span')?.textContent ?? ''
			)
		})
	)
);

const storedFiles = extract((state) => {
	const surface = state.window.location.pathname.endsWith('/admin/support')
		? 'admin-support'
		: 'support';
	const files: Record<string, string[]> = {};
	let record: unknown;
	try {
		record = JSON.parse(state.window.localStorage.getItem(`attachments:${surface}`) ?? '{}');
	} catch {
		return files;
	}
	if (typeof record !== 'object' || record === null) return files;
	for (const [thread, items] of Object.entries(record)) {
		const list: unknown = items;
		if (!Array.isArray(list)) continue;
		files[thread] = list.flatMap((item: unknown) =>
			typeof item === 'object' && item !== null && 'name' in item && typeof item.name === 'string'
				? [item.name]
				: []
		);
	}
	return files;
});

const viewport = extract((state) => state.window.innerWidth);

const sentFrom = extract((state) => {
	const serialized = JSON.stringify(state.lastAction);
	const sends =
		serialized === '{"PressKey":{"code":13}}' || serialized.includes('"test_id":"chat-input-send"');
	const focused = state.document.activeElement;
	return sends && focused?.tagName === 'TEXTAREA' ? focused.getAttribute('data-thread-id') : null;
});

type Home = { path: string; document: number };

function moved(home: Home): boolean {
	const here = place.current;
	return here.path !== home.path || here.document !== home.document;
}

function composerOf(thread: string) {
	return composers.current.find((shown) => shown.thread === thread) ?? null;
}

function draftOf(thread: string): string | null {
	return composerOf(thread)?.draft ?? null;
}

function filesStoredFor(thread: string): string[] {
	return storedFiles.current[thread] ?? [];
}

function onlyThreadComposer() {
	const [only, ...others] = composers.current.filter((shown) => shown.thread !== null);
	if (only === undefined || only.thread === null || others.length > 0) return null;
	return { ...only, thread: only.thread };
}

function onlyThreadDraft(): { thread: string; draft: string } | null {
	const only = onlyThreadComposer();
	if (only === null || only.draft.trim() === '') return null;
	return only;
}

function awaitsReturn(thread: string, draft: string, home: Home, left: boolean): Formula | boolean {
	if (moved(home)) return true;
	const shown = draftOf(thread);
	if (shown === null) return next(() => awaitsReturn(thread, draft, home, true));
	return !left || sentFrom.current === thread || shown.includes(draft);
}

export const threadKeepsItsDraft: Formula = always(() => {
	const shown = onlyThreadDraft();
	if (shown === null) return true;
	const { path, document } = place.current;
	return next(() => awaitsReturn(shown.thread, shown.draft, { path, document }, false));
});

function awaitsFiles(thread: string, home: Home, left: boolean): Formula | boolean {
	if (moved(home)) return true;
	const shown = composerOf(thread);
	if (shown === null) return next(() => awaitsFiles(thread, home, true));
	return (
		!left || sentFrom.current === thread || showsEveryFile(shown.files, filesStoredFor(thread))
	);
}

export const threadKeepsItsFiles: Formula = always(() => {
	const shown = onlyThreadComposer();
	const files = shown === null ? [] : filesStoredFor(shown.thread);
	if (shown === null || files.length === 0 || !showsEveryFile(shown.files, files)) return true;
	const { path, document } = place.current;
	return next(() => awaitsFiles(shown.thread, { path, document }, false));
});

export const layoutKeepsTheDraft: Formula = always(() => {
	const shown = onlyThreadDraft();
	if (shown === null) return true;
	const width = viewport.current;
	return next(() => {
		if (viewport.current === width) return true;
		const later = draftOf(shown.thread);
		return later === null || later.includes(shown.draft);
	});
});
