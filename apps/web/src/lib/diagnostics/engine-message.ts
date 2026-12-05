import { redactText } from './redact';

export const REDACTED = '[redacted]';
// What the engine filled in from the program, in a kept engine message.
const ELIDED = '…';

// Every exception message is replaced, keeping type and stack, unless it is one
// of the engine messages below, and those keep the engine's wording only: each
// part the engine filled in becomes `…`, because a property name can be a
// grant and a callee can be any identifier. The type is no guide on its own:
// JSC's JSON.parse SyntaxError quotes the parsed text, and Node's URL TypeError
// quotes the URL. The wording is JavaScriptCore's (Bun 1.4.3) and V8's (Node,
// Chromium); a message only shaped like one, with spaces where the engine
// writes a source path, stays replaced. The last three are the fixed TypeError
// a rejected fetch() carries on a network failure in Chromium, Safari and
// Firefox; they name no request, so they stay whole and nothing may follow them.
const SOURCE_PATH = String.raw`[\w.$\[\]'"]+`;
const ENGINE_MESSAGES: ReadonlyArray<readonly [RegExp, (match: RegExpExecArray) => string]> = [
	[
		new RegExp(String.raw`^(undefined|null) is not an object \(evaluating '${SOURCE_PATH}'\)$`),
		([, value]) => `${value} is not an object (evaluating '${ELIDED}')`
	],
	[
		new RegExp(
			String.raw`^Cannot (read|set) properties of (undefined|null) \((reading|setting) '${SOURCE_PATH}'\)$`
		),
		([, verb, value, access]) => `Cannot ${verb} properties of ${value} (${access} '${ELIDED}')`
	],
	[
		new RegExp(
			String.raw`^${SOURCE_PATH} is not a function(?:\. \(In '${SOURCE_PATH}\(\)', '${SOURCE_PATH}' is (undefined|null)\))?$`
		),
		([, value]) =>
			value
				? `${ELIDED} is not a function. (In '${ELIDED}()', '${ELIDED}' is ${value})`
				: `${ELIDED} is not a function`
	],
	[/^Can't find variable: [\w$]+$/, () => `Can't find variable: ${ELIDED}`],
	[/^[\w$]+ is not defined$/, () => `${ELIDED} is not defined`],
	[
		/^Cannot access '[\w$]+' before initialization\.?$/,
		() => `Cannot access '${ELIDED}' before initialization`
	],
	[/^Maximum call stack size exceeded\.?$/, () => 'Maximum call stack size exceeded'],
	[/^Failed to fetch$/, () => 'Failed to fetch'],
	[/^Load failed$/, () => 'Load failed'],
	[
		/^NetworkError when attempting to fetch resource\.$/,
		() => 'NetworkError when attempting to fetch resource.'
	]
];
const ENGINE_ERROR_TYPES = new Set(['TypeError', 'RangeError', 'ReferenceError']);

export function engineMessage(type: string | undefined, message: string): string {
	if (!type || !ENGINE_ERROR_TYPES.has(type)) return REDACTED;
	for (const [pattern, wording] of ENGINE_MESSAGES) {
		const match = pattern.exec(message);
		if (match) return wording(match);
	}
	return REDACTED;
}

// A frame's file can be the page it ran on, and a page URL carries its query
// (`/reset-password?token=`). The path stays for source maps and grouping.
export function frameLocation(location: string): string {
	const end = location.search(/[?#]/);
	return redactText(end === -1 ? location : location.slice(0, end));
}
