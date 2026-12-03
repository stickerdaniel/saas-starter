import { always, next, type ActionGenerator, type Formula } from '@antithesishq/bombadil';
import { isAction } from '@antithesishq/bombadil/actions';
import { extract, weighted, type ActionTemplate } from '@antithesishq/bombadil/browser';
import {
	back,
	clicks,
	inputs,
	scroll,
	waitOnce
} from '@antithesishq/bombadil/browser/defaults/actions';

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

type Home = { path: string; document: number };

function draftOf(thread: string): string | null {
	return composers.current.find((shown) => shown.thread === thread)?.draft ?? null;
}

function awaitsReturn(thread: string, draft: string, home: Home, left: boolean): Formula | boolean {
	const here = place.current;
	if (here.path !== home.path || here.document !== home.document) return true;
	const shown = draftOf(thread);
	if (shown === null) return next(() => awaitsReturn(thread, draft, home, true));
	return !left || shown.includes(draft);
}

export const threadKeepsItsDraft: Formula = always(() => {
	const [only, ...others] = composers.current.filter((shown) => shown.thread !== null);
	if (only === undefined || only.thread === null || others.length > 0) return true;
	if (only.draft.trim() === '') return true;
	const { thread, draft } = only;
	const { path, document } = place.current;
	return next(() => awaitsReturn(thread, draft, { path, document }, false));
});

const staysOnSurface = clicks.filter((action) => {
	if (!isAction(action, 'Click')) return true;
	const { tag, href } = action.Click.fingerprint;
	return tag !== 'a' || (href !== null && href.includes('support='));
});

export const supportActions: ActionGenerator<ActionTemplate> = weighted([
	[100, staysOnSurface],
	[100, inputs],
	[5, scroll],
	[5, waitOnce],
	[1, back]
]);
