import { always, next, type Formula } from '@antithesishq/bombadil';
import { extract } from '@antithesishq/bombadil/browser';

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
		(field) => ({ thread: field.dataset.threadId ?? null, draft: field.value })
	)
);

const viewport = extract((state) => state.window.innerWidth);

type Home = { path: string; document: number };

function draftOf(thread: string): string | null {
	return composers.current.find((shown) => shown.thread === thread)?.draft ?? null;
}

function onlyThreadDraft(): { thread: string; draft: string } | null {
	const [only, ...others] = composers.current.filter((shown) => shown.thread !== null);
	if (only === undefined || only.thread === null || others.length > 0) return null;
	if (only.draft.trim() === '') return null;
	return { thread: only.thread, draft: only.draft };
}

function awaitsReturn(thread: string, draft: string, home: Home, left: boolean): Formula | boolean {
	const here = place.current;
	if (here.path !== home.path || here.document !== home.document) return true;
	const shown = draftOf(thread);
	if (shown === null) return next(() => awaitsReturn(thread, draft, home, true));
	return !left || shown.includes(draft);
}

export const threadKeepsItsDraft: Formula = always(() => {
	const shown = onlyThreadDraft();
	if (shown === null) return true;
	const { path, document } = place.current;
	return next(() => awaitsReturn(shown.thread, shown.draft, { path, document }, false));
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
