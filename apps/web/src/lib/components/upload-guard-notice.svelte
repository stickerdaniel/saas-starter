<script lang="ts">
	import { getTranslate } from '@tolgee/svelte';
	import { watch } from 'runed';
	import { toast } from 'svelte-sonner';
	import { updated } from '$app/state';
	import { analyticsPreferencesContext } from '#lib/analytics/preferences.svelte.ts';
	import { activeUploadsContext } from '#lib/hooks/active-uploads.svelte.ts';

	// Renders nothing. It exists because the navigation guard lives in the root
	// layout's script, which runs outside TolgeeProvider and so has no $t.
	const { t } = getTranslate();
	const activeUploads = activeUploadsContext.get();
	const preferences = analyticsPreferencesContext.get();

	// Safe to miss: nothing was lost, the upload is still visibly running, and the
	// page has not moved. The user can simply click again once it finishes.
	watch(
		() => activeUploads.blockedCount,
		(count) => {
			if (count === 0) return;
			toast.info($t('common.upload_in_progress'));
		}
	);

	// A deploy replaced the app: app.html kept the page for a file in flight, or
	// the version poll found a new build while the tab sat idle. Offered until the
	// user takes or dismisses it; reloading mid-upload still gets the browser's
	// leave prompt. On narrow screens the toast would cover the consent banner, so
	// the offer waits until the banner closes.
	let reloadPending = $state(false);
	const consentOpen = $derived(preferences.state.enabled && preferences.state.bannerOpen);

	watch(
		() => activeUploads.heldReloadCount,
		(count) => {
			if (count > 0) reloadPending = true;
		}
	);

	watch(
		() => updated.current,
		(deployed) => {
			if (deployed) reloadPending = true;
		}
	);

	watch([() => reloadPending, () => consentOpen], ([pending, blocked]) => {
		if (!pending || blocked) return;
		reloadPending = false;
		toast.info($t('common.update_available'), {
			id: 'deploy-reload-held',
			duration: Number.POSITIVE_INFINITY,
			closeButton: true,
			action: {
				label: $t('common.reload'),
				// Prevented so the notice stays when the user keeps the page at the
				// browser's leave prompt; a reload that goes through replaces it anyway.
				onClick: (event) => {
					event.preventDefault();
					location.reload();
				}
			}
		});
	});
</script>
