import { type ActionGenerator } from '@antithesishq/bombadil';
import { isAction } from '@antithesishq/bombadil/actions';
import { actions, weighted, type ActionTemplate } from '@antithesishq/bombadil/browser';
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
	threadKeepsItsDraft
} from './chat.ts';
import { SEEDED_QUESTION } from './seed.ts';

const staysOnAdminSupport = clicks.filter((action) => {
	if (!isAction(action, 'Click')) return true;
	const { id, tag, href } = action.Click.fingerprint;
	// The user menu holds Log out, which ends the session the run signed in with.
	if (id === 'user-menu-trigger') return false;
	return tag !== 'a' || (href !== null && href.includes('/admin/support'));
});

const conversationClicks = staysOnAdminSupport.filter((action) => {
	if (!isAction(action, 'Click')) return false;
	const { tag, textContent } = action.Click.fingerprint;
	return tag === 'textarea' || (textContent?.includes(SEEDED_QUESTION) ?? false);
});

const viewports = actions(() =>
	[960, 1100, 1366].map((width) => ({ SetViewport: { width, height: 800 } }))
);

const escape = actions(() => [{ PressKey: { code: 27 } }]);

export const adminSupportActions: ActionGenerator<ActionTemplate> = weighted([
	[100, conversationClicks],
	[50, staysOnAdminSupport],
	[100, inputs],
	[2, viewports],
	[5, escape],
	[5, scroll],
	[5, waitOnce],
	[1, back]
]);
