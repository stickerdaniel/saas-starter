<script module lang="ts">
	import { ActiveUploads, activeUploadsContext } from '#lib/hooks/active-uploads.svelte.ts';

	export const adminSupportPage: { activeUploads?: ActiveUploads } = {};
</script>

<script lang="ts">
	import AdminSupportPage from '../+page.svelte';

	const activeUploads = new ActiveUploads();
	activeUploadsContext.set(activeUploads);
	adminSupportPage.activeUploads = activeUploads;
</script>

<AdminSupportPage />
