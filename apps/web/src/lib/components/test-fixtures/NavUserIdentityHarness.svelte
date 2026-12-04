<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import * as Sidebar from '@repo/ui/src/components/ui/sidebar/index.ts';
	import NavUser from '#lib/components/nav-user.svelte';
	import { ImpersonationState, impersonationContext } from '#lib/hooks/use-impersonation.svelte.ts';

	let { user }: ComponentProps<typeof NavUser> = $props();

	// The root layout owns this in the app; the user menu only reads it.
	impersonationContext.set(new ImpersonationState());
</script>

<!-- The app shell's sidebar provides the context the user menu reads. -->
<Sidebar.Provider afterNavigate={() => {}}>
	<NavUser {user} />
</Sidebar.Provider>
