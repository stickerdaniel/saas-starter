import { authClient } from '#lib/auth-client.js';

let pending: Promise<string | null> | null = null;

// Tabs share the session cookie but not the session store, and two tabs that
// each issue a visitor session leave one of them without its cookie.
const oneTabAtATime = <T>(task: () => Promise<T>): Promise<T> =>
	typeof navigator !== 'undefined' && navigator.locks
		? navigator.locks.request('visitor-session', task)
		: task();

// The cookie decides, because the session store of an open tab can name a
// visitor that no longer exists.
async function issueVisitorSession(): Promise<string | null> {
	const { data } = await authClient.getSession();
	if (data) {
		authClient.$store.notify('$sessionSignal');
		return data.user.id;
	}
	const { error } = await authClient.signIn.anonymous();
	if (error) throw new Error(`Visitor session refused with status ${error.status}`);
	return null;
}

/** The user the session cookie already named, or `null` after issuing a new visitor. */
export function ensureSession(): Promise<string | null> {
	pending ??= oneTabAtATime(issueVisitorSession).finally(() => {
		pending = null;
	});
	return pending;
}
