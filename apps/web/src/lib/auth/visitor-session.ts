import { authClient } from '#lib/auth-client.js';

let pending: Promise<void> | null = null;

const settledSession = () =>
	new Promise<unknown>((resolve) => {
		let settled = false;
		const unsubscribe = authClient.useSession().subscribe(({ isPending, data }) => {
			if (settled || isPending) return;
			settled = true;
			resolve(data);
			queueMicrotask(() => unsubscribe());
		});
	});

// Tabs share the session cookie but not the session store, and two tabs that
// each issue a visitor session leave one of them without its cookie.
const oneTabAtATime = (task: () => Promise<void>): Promise<void> =>
	typeof navigator !== 'undefined' && navigator.locks
		? navigator.locks.request('visitor-session', task)
		: task();

async function issueVisitorSession() {
	if (await settledSession()) return;
	const { data } = await authClient.getSession();
	if (data) {
		authClient.$store.notify('$sessionSignal');
		return;
	}
	const { error } = await authClient.signIn.anonymous();
	if (error) throw new Error(`Visitor session refused with status ${error.status}`);
}

export function ensureSession(): Promise<void> {
	pending ??= oneTabAtATime(issueVisitorSession).finally(() => {
		pending = null;
	});
	return pending;
}
