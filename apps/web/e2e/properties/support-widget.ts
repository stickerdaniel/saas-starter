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
	noReportedClientErrors,
	noUncaughtExceptions,
	noUnhandledPromiseRejections,
	threadKeepsItsDraft
} from './chat.ts';

const staysOnSurface = clicks.filter((action) => {
	if (!isAction(action, 'Click')) return true;
	const { tag, href } = action.Click.fingerprint;
	return tag !== 'a' || (href !== null && href.includes('support='));
});

const intoConversation = staysOnSurface.filter((action) => {
	if (!isAction(action, 'Click')) return false;
	const { accessibleName, textContent } = action.Click.fingerprint;
	return (
		(accessibleName?.startsWith('Open feedback') ?? false) ||
		textContent?.trim() === 'Start a new conversation'
	);
});

// The open language menu offers only links that leave the surface, so Escape is the way out of it.
const escape = actions(() => [{ PressKey: { code: 27 } }]);

export const supportActions: ActionGenerator<ActionTemplate> = weighted([
	[100, intoConversation],
	[100, staysOnSurface],
	[100, inputs],
	[5, escape],
	[5, scroll],
	[5, waitOnce],
	[1, back]
]);
