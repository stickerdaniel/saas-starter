<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import OrganizationNameCard from './organization-name-card.svelte';
	import OrganizationMembersCard from './organization-members-card.svelte';
	import OrganizationInvitationsCard from './organization-invitations-card.svelte';
	import OrganizationLeaveCard from './organization-leave-card.svelte';
	import OrganizationStatus from './organization-status.svelte';
	import { minuteClock } from '#lib/organizations/minute-clock.svelte.ts';
	import { isManager } from './organization-rules.ts';

	const current = useQuery(api.organizations.queries.current, {});
	const detail = $derived(current.isStale ? undefined : current.data);
</script>

{#if current.error}
	<OrganizationStatus status="failed" />
{:else if detail}
	{#key detail.organization.id}
		<OrganizationNameCard {detail} />
		<OrganizationMembersCard {detail} />
		{#if isManager(detail.role) && detail.invitations.length > 0}
			<OrganizationInvitationsCard {detail} now={minuteClock.now} />
		{/if}
		{#if detail.members.length > 1}
			<OrganizationLeaveCard {detail} />
		{/if}
	{/key}
{:else}
	<OrganizationStatus status="loading" />
{/if}
