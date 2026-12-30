<script lang="ts">
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';

	let { seen }: { seen: (state: string) => void } = $props();

	const auth = useAuth();

	const state = $derived.by(() => {
		if (auth.isAuthenticated) return 'signed in';
		if (auth.isVisitor) return 'visitor';
		return auth.isLoading ? 'loading' : 'signed out';
	});

	$effect(() => seen(state));
</script>
