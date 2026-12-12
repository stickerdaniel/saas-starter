<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { toast } from 'svelte-sonner';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { refusalText } from '#lib/organizations/refusals.js';
	import { isManager, type OrganizationDetail } from './organization-rules.ts';

	let { detail }: { detail: OrganizationDetail } = $props();

	const { t } = getTranslate();
	const client = useConvexClient();
	const titleId = $props.id();

	let name = $derived(detail.organization.name);
	let saving = $state(false);
	const trimmed = $derived(name.trim());
	const unchanged = $derived(trimmed === '' || trimmed === detail.organization.name);

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (unchanged) return;
		saving = true;
		try {
			await client.mutation(api.organizations.mutations.update, {
				organizationId: detail.organization.id,
				name: trimmed
			});
			toast.success($t('settings.organization.name.saved'));
		} catch (error) {
			toast.error(refusalText($t, error));
		} finally {
			saving = false;
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title id={titleId}><T keyName="settings.organization.name.title" /></Card.Title>
		<Card.Description>
			{#if detail.members.length === 1}
				<T keyName="settings.organization.name.description_first" />
			{:else}
				<T keyName="settings.organization.name.description" />
			{/if}
		</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if isManager(detail.role)}
			<form class="flex gap-2" onsubmit={save}>
				<Input
					bind:value={name}
					aria-labelledby={titleId}
					maxlength={100}
					autocomplete="organization"
					class="min-w-0 flex-1"
				/>
				<Button type="submit" disabled={unchanged || saving}>
					<T keyName="settings.organization.name.save" />
				</Button>
			</form>
		{:else}
			<p class="font-medium">{detail.organization.name}</p>
		{/if}
	</Card.Content>
</Card.Root>
