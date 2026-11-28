import { onDestroy } from 'svelte';
import { useAuth as useSessionAuth } from '@mmailaender/convex-better-auth-svelte/svelte';
import { authClient } from '#lib/auth-client.js';
import { isVisitor } from '#lib/confect/utils/visitor.js';

export function useAuth() {
	const auth = useSessionAuth();
	let visitor = $state(false);
	onDestroy(
		authClient.useSession().subscribe(({ data }) => {
			if (data?.user) visitor = isVisitor(data.user);
		})
	);
	return {
		get isLoading() {
			return auth.isLoading;
		},
		get isAuthenticated() {
			return auth.isAuthenticated && !visitor;
		},
		fetchAccessToken: auth.fetchAccessToken
	};
}
