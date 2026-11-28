import { useAuth as useSessionAuth } from '@mmailaender/convex-better-auth-svelte/svelte';
import { fromStore } from 'svelte/store';
import { authClient } from '#lib/auth-client.js';
import { isVisitor } from './visitor';

export function useAuth() {
	const auth = useSessionAuth();
	const session = fromStore(authClient.useSession());
	return {
		get isLoading() {
			return auth.isLoading;
		},
		get isAuthenticated() {
			return auth.isAuthenticated && !isVisitor(session.current.data?.user);
		},
		fetchAccessToken: auth.fetchAccessToken
	};
}
