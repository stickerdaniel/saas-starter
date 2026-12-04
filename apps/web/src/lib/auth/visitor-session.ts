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

export function ensureSession(): Promise<void> {
	pending ??= settledSession()
		.then(async (session) => {
			if (session) return;
			const { error } = await authClient.signIn.anonymous();
			if (error) throw new Error(`Visitor session refused with status ${error.status}`);
		})
		.finally(() => {
			pending = null;
		});
	return pending;
}
