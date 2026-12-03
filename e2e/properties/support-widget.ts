import { type ActionGenerator } from '@antithesishq/bombadil';
import { isAction } from '@antithesishq/bombadil/actions';
import { weighted, type ActionTemplate } from '@antithesishq/bombadil/browser';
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

export const supportActions: ActionGenerator<ActionTemplate> = weighted([
	[100, staysOnSurface],
	[100, inputs],
	[5, scroll],
	[5, waitOnce],
	[1, back]
]);
