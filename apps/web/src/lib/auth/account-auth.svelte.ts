import { getContext, onDestroy, setContext } from 'svelte';
import { useAuth as useSessionAuth } from '@mmailaender/convex-better-auth-svelte/svelte';
import { authClient } from '#lib/auth-client.js';
import { isVisitor } from '@repo/backend/confect/utils/visitor.ts';

const SESSION_KIND = Symbol.for('saas-starter/account-auth/session-kind');

type SessionKind = { readonly visitor: boolean };

export function trackSessionKind() {
	let visitor = $state(false);
	onDestroy(
		authClient.useSession().subscribe(({ data }) => {
			if (data?.user) visitor = isVisitor(data.user);
		})
	);
	setContext<SessionKind>(SESSION_KIND, {
		get visitor() {
			return visitor;
		}
	});
}

export function useAuth() {
	const auth = useSessionAuth();
	const kind = getContext<SessionKind | undefined>(SESSION_KIND);
	if (!kind) {
		throw new Error('useAuth must be used below a component that called trackSessionKind');
	}
	return {
		get isLoading() {
			return auth.isLoading;
		},
		get isAuthenticated() {
			return auth.isAuthenticated && !kind.visitor;
		},
		get isVisitor() {
			return auth.isAuthenticated && kind.visitor;
		},
		fetchAccessToken: auth.fetchAccessToken
	};
}
