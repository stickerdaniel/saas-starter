<script lang="ts">
	import { untrack } from 'svelte';
	import LazyToaster from '@repo/ui/src/components/ui/sonner/lazy-toaster.svelte';
	import UploadGuardNotice from '#lib/components/upload-guard-notice.svelte';
	import {
		AnalyticsPreferences,
		analyticsPreferencesContext
	} from '#lib/analytics/preferences.svelte.ts';
	import { activeUploadsContext, type ActiveUploads } from '#lib/hooks/active-uploads.svelte.ts';

	const {
		uploads,
		preferences = new AnalyticsPreferences({ enabled: false, reason: 'unconfigured' })
	}: { uploads: ActiveUploads; preferences?: AnalyticsPreferences } = $props();

	activeUploadsContext.set(untrack(() => uploads));
	analyticsPreferencesContext.set(untrack(() => preferences));
</script>

<LazyToaster />
<UploadGuardNotice />
