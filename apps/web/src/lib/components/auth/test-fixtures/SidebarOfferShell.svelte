<script lang="ts">
	import { untrack } from 'svelte';
	import { claim } from '#lib/interruptions.svelte.ts';
	import SidebarPasskeyOffer from '../sidebar-passkey-offer.svelte';
	import { PasskeyNudgeClaim } from '../passkey-enrollment.svelte.ts';
	let { banner = false }: { banner?: boolean } = $props();
	// Stands in for the consent banner, which outranks the offer.
	let bannerOpen = $state(untrack(() => banner));
	claim('consent', 200, () => (bannerOpen ? 'show' : 'none'));
	// Owned here like the app shell owns it, so the card can remount around it.
	const nudge = new PasskeyNudgeClaim(() => true);
	// Stands in for a later interruption that the offer outranks.
	const survey = claim('survey', 50, () => 'pending');
	const surveyAhead = $derived(survey.ahead.map((entry) => `${entry.id}:${entry.want}`).join());
	// Stands in for the sidebar switching between the desktop rail and the mobile sheet.
	let cardMounted = $state(true);
</script>

<button type="button" onclick={() => (cardMounted = !cardMounted)}>Remount card</button>
<button type="button" onclick={() => (bannerOpen = false)}>Close banner</button>
<button type="button" onclick={() => (bannerOpen = true)}>Open banner</button>
<output data-testid="survey-ahead">{surveyAhead}</output>
{#if nudge.shows && cardMounted}<SidebarPasskeyOffer {nudge} />{/if}
