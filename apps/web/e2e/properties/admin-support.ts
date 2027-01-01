import { type ActionGenerator } from '@antithesishq/bombadil';
import { isAction } from '@antithesishq/bombadil/actions';
import { actions, extract, weighted, type ActionTemplate } from '@antithesishq/bombadil/browser';
import {
	back,
	clicks,
	inputs,
	scroll,
	waitOnce
} from '@antithesishq/bombadil/browser/defaults/actions';

export {
	layoutKeepsTheDraft,
	noReportedClientErrors,
	noUncaughtExceptions,
	noUnhandledPromiseRejections,
	threadKeepsItsDraft,
	threadKeepsItsFiles
} from './chat.ts';
import { ATTACHMENT_FIXTURE, SEEDED_QUESTION } from './seed.ts';

// A click on a link before hydration loads the page anew instead of navigating in the client.
const hydrated = extract((state) => state.document.documentElement.hasAttribute('data-hydrated'));

const staysOnAdminSupport = clicks.filter((action) => {
	if (!isAction(action, 'Click')) return true;
	const { id, tag, href, testId } = action.Click.fingerprint;
	// The user menu and the marketing header hold Log out, which ends the session the run signed in with.
	if (id === 'user-menu-trigger' || testId === 'logout-button' || testId === 'marketing-nav-logout')
		return false;
	return tag !== 'a' || (hydrated.current && href !== null && href.includes('/admin/support'));
});

const threadRows = staysOnAdminSupport.filter(
	(action) =>
		isAction(action, 'Click') &&
		(action.Click.fingerprint.textContent?.includes(SEEDED_QUESTION) ?? false)
);

const allThreads = staysOnAdminSupport.filter(
	(action) => isAction(action, 'Click') && action.Click.fingerprint.textContent?.trim() === 'All'
);

const composerClicks = staysOnAdminSupport.filter(
	(action) => isAction(action, 'Click') && action.Click.fingerprint.tag === 'textarea'
);

const viewports = actions(() =>
	[960, 1100, 1366].map((width) => ({ SetViewport: { width, height: 800 } }))
);

const escape = actions(() => [{ PressKey: { code: 27 } }]);

const FILE_INPUT = 'input[type="file"]:not([disabled])';

const fileInputShown = extract(
	(state) => state.document.querySelector('input[type="file"]:not([disabled])') !== null
);

const attachments = actions(() =>
	fileInputShown.current
		? [{ SetFileInputFiles: { selector: FILE_INPUT, files: [ATTACHMENT_FIXTURE.path] } }]
		: []
);

export const adminSupportActions: ActionGenerator<ActionTemplate> = weighted([
	[100, threadRows],
	[100, composerClicks],
	[10, allThreads],
	[50, staysOnAdminSupport],
	[100, inputs],
	[2, viewports],
	[4, attachments],
	[5, escape],
	[5, scroll],
	[5, waitOnce],
	[1, back]
]);
