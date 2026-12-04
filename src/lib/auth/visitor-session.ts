import { authClient } from '#lib/auth-client.js';

let pending: Promise<void> | null = null;

export function signInVisitor(): Promise<void> {
	pending ??= authClient.signIn
		.anonymous()
		.then(({ error }) => {
			if (error) throw new Error(`Visitor session refused with status ${error.status}`);
		})
		.finally(() => {
			pending = null;
		});
	return pending;
}

function settledSessionUserId(): Promise<string | null> {
	return new Promise((resolve) => {
		let settled = false;
		const unsubscribe = authClient.useSession().subscribe((session) => {
			if (settled || session.isPending) return;
			settled = true;
			resolve(session.data?.user?.id ?? null);
			queueMicrotask(() => unsubscribe());
		});
	});
}

export async function ensureSession(): Promise<void> {
	if (await settledSessionUserId()) return;
	await signInVisitor();
}
