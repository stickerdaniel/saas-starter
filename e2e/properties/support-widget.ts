import { always, type ActionGenerator, type Formula } from '@antithesishq/bombadil';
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
