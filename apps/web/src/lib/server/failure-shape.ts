import { REDACTED, engineMessage, frameLocation } from '#lib/diagnostics/sentry-projection.js';
import { redactText } from '#lib/diagnostics/redact.js';

export type FailureShape = {
	name: string;
	message: string;
	frames: string[];
	cause?: FailureShape;
};

const CAUSE_DEPTH = 3;
const MAX_FRAMES = 20;
const MAX_STACK_CHARS = 16 * 1024;
const MAX_FRAME_CHARS = 500;
// A callee as V8 and JavaScriptCore print it: an identifier path, optionally
// after `async ` or `new `, such as `Object.<anonymous>` or `async handle`.
const CALLEE = /^(?:async |new )?[\w$.<>[\]]{1,200}$/;
// Where a frame ran: a URL, an absolute path or an engine placeholder, or a
// relative path with its `:line:column`, as workerd prints a bundle and
// SvelteKit a source-mapped route such as `src/routes/(app)/+page.server.ts`.
const FRAME_LOCATION =
	/^(?:[a-z][\w+.-]*:\/\/\S+|\/\S+|[A-Za-z]:\\\S+|node:\S+|[\w.+()[\]-]+(?:\/[\w.+()[\]-]+)*:\d+:\d+|<anonymous>|native)$/;
const PATH_SEGMENTS = 3;

function read(error: object, key: string): unknown {
	try {
		return Reflect.get(error, key);
	} catch {
		return undefined;
	}
}

// A path keeps its last segments: enough to find the module, without the
// host's directories, which can name an account.
function shortLocation(raw: string): string {
	const location = frameLocation(raw);
	if (/^[a-z][\w+.-]*:\/\/[^/]/.test(location) && !location.startsWith('file://')) return location;
	const segments = location.replace(/^file:\/\//, '').split(/[\\/]/);
	return segments.slice(-PATH_SEGMENTS).join('/');
}

function frameOf(line: string): string | undefined {
	if (line.length > MAX_FRAME_CHARS) return undefined;
	const text = line.trim();
	let callee: string | undefined;
	let location: string;
	if (text.startsWith('at ')) {
		const rest = text.slice(3);
		const open = rest.lastIndexOf(' (');
		if (rest.endsWith(')') && open > 0) {
			callee = rest.slice(0, open);
			location = rest.slice(open + 2, -1);
		} else {
			location = rest;
		}
	} else {
		const at = text.indexOf('@');
		if (at < 0) return undefined;
		callee = text.slice(0, at) || undefined;
		location = text.slice(at + 1);
	}
	if (callee !== undefined && !CALLEE.test(callee)) return undefined;
	if (!FRAME_LOCATION.test(location)) return undefined;
	const shortened = shortLocation(location);
	return callee ? `${redactText(callee)} (${shortened})` : shortened;
}

// The stack starts with `name: message`, which can span lines and quote user
// input. Frames are read only after it, and a stack that does not start with
// it, because the name or message changed since it was captured, gives none.
function framesOf(stack: unknown, header: string): string[] {
	if (typeof stack !== 'string' || !(stack === header || stack.startsWith(`${header}\n`))) {
		return [];
	}
	const body = stack.slice(header.length);
	const frames: string[] = [];
	for (const line of body.slice(0, MAX_STACK_CHARS).split('\n')) {
		const frame = frameOf(line);
		if (frame) frames.push(frame);
		if (frames.length === MAX_FRAMES) break;
	}
	return frames;
}

function shape(error: unknown, depth: number): FailureShape {
	if (typeof error !== 'object' || error === null) {
		return { name: error === null ? 'null' : typeof error, message: REDACTED, frames: [] };
	}
	const rawName = read(error, 'name');
	const name = typeof rawName === 'string' && /^[\w$.]{1,64}$/.test(rawName) ? rawName : 'Object';
	const message = read(error, 'message');
	const text = typeof message === 'string' ? message : '';
	const header = text ? `${String(rawName)}: ${text}` : String(rawName);
	const shaped: FailureShape = {
		name,
		message: typeof message === 'string' ? engineMessage(name, message) : REDACTED,
		frames: framesOf(read(error, 'stack'), header)
	};
	const cause = read(error, 'cause');
	if (cause !== undefined && depth < CAUSE_DEPTH) shaped.cause = shape(cause, depth + 1);
	return shaped;
}

/**
 * A thrown value as a Sentry event may carry it, for a log line: the type and
 * stack frames of the error and of its causes three levels deep, and an engine
 * message's wording. Every other message is replaced, because it can quote
 * user input. Never throws, whatever the value's getters do.
 */
export function failureShape(error: unknown): FailureShape {
	return shape(error, 0);
}
