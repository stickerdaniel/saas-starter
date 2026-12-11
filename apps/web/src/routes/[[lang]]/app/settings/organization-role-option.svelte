<script lang="ts">
	import { T } from '@tolgee/svelte';
	import type { OrganizationRole } from '#lib/organizations/roles.js';

	let { role }: { role: OrganizationRole } = $props();
</script>

<span class="flex min-w-0 flex-col text-left">
	<span class="font-medium"><T keyName={`settings.organization.roles.${role}.name`} /></span>
	<span class="text-xs text-muted-foreground">
		<T keyName={`settings.organization.roles.${role}.description`} />
	</span>
</span>
