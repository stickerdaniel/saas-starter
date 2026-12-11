<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { T } from '@tolgee/svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import { Skeleton } from '@repo/ui/src/components/ui/skeleton/index.ts';
	import OrganizationNameCard from './organization-name-card.svelte';
	import OrganizationInviteCard from './organization-invite-card.svelte';
	import OrganizationMembersCard from './organization-members-card.svelte';
	import OrganizationLeaveCard from './organization-leave-card.svelte';
	import { minuteClock } from '#lib/organizations/minute-clock.svelte.ts';
	import { isManager } from './organization-rules.ts';

	const current = useQuery(api.organizations.queries.current, {});
	const detail = $derived(current.isStale ? undefined : current.data);
</script>

{#if current.error}
	<Card.Root>
		<Card.Content>
			<p role="alert" class="text-muted-foreground">
				<T keyName="settings.organization.load_failed" />
			</p>
		</Card.Content>
	</Card.Root>
{:else if detail}
	{#key detail.organization.id}
		<OrganizationNameCard {detail} />
		{#if isManager(detail.role)}
			<OrganizationInviteCard {detail} now={minuteClock.now} />
		{/if}
		<OrganizationMembersCard {detail} />
		{#if detail.members.length > 1}
			<OrganizationLeaveCard {detail} />
		{/if}
	{/key}
{:else}
	<div role="status" class="space-y-6">
		<span class="sr-only"><T keyName="settings.organization.loading" /></span>
		<Skeleton class="h-36 w-full" />
		<Skeleton class="h-36 w-full" />
	</div>
{/if}
