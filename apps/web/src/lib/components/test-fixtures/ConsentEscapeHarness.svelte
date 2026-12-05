<script lang="ts">
	import { untrack } from 'svelte';
	import AnalyticsConsentBanner from '#lib/components/analytics/analytics-consent-banner.svelte';
	import {
		type AnalyticsPreferences,
		analyticsPreferencesContext
	} from '#lib/analytics/preferences.svelte.ts';

	const { preferences }: { preferences: AnalyticsPreferences } = $props();

	analyticsPreferencesContext.set(untrack(() => preferences));
</script>

<AnalyticsConsentBanner />
