import { getContext, onDestroy, setContext } from 'svelte';
import { useConvexClient } from 'convex-svelte';
import { useAuth as useSessionAuth } from '@mmailaender/convex-better-auth-svelte/svelte';
import { authClient } from '#lib/auth-client.js';
import { isVisitor } from '@repo/backend/confect/utils/visitor.ts';

const SESSION_KIND = Symbol.for('saas-starter/account-auth/session-kind');

const TOKEN_DEADLINE = 20_000;

type SessionKind = { visitor: boolean; convexVisitor: boolean; stalled: boolean };

export function trackSessionKind() {
	const convex = useConvexClient();
	const kind = $state<SessionKind>({ visitor: false, convexVisitor: false, stalled: false });
	onDestroy(
		authClient.useSession().subscribe(({ data }) => {
			if (data?.user) kind.visitor = isVisitor(data.user);
		})
	);
	$effect(() =>
		convex.client.addOnTransitionHandler(() => {
			kind.convexVisitor = isVisitor(convex.getAuth()?.decoded);
		})
	);
	$effect(() => {
		if (kind.visitor || !kind.convexVisitor) return;
		const deadline = setTimeout(() => (kind.stalled = true), TOKEN_DEADLINE);
		return () => {
			clearTimeout(deadline);
			kind.stalled = false;
		};
	});
	setContext(SESSION_KIND, kind);
}

export function useAuth() {
	const auth = useSessionAuth();
	const kind = getContext<SessionKind | undefined>(SESSION_KIND);
	if (!kind) {
		throw new Error('useAuth must be used below a component that called trackSessionKind');
	}
	return {
		get isLoading() {
			const switching = !kind.visitor && kind.convexVisitor && !kind.stalled;
			return auth.isLoading || (auth.isAuthenticated && switching);
		},
		get isAuthenticated() {
			return auth.isAuthenticated && !kind.visitor && !kind.convexVisitor;
		},
		get isVisitor() {
			return auth.isAuthenticated && kind.visitor;
		},
		fetchAccessToken: auth.fetchAccessToken
	};
}
