<script lang="ts">
	import { T } from '@tolgee/svelte';
	import { Badge } from '@repo/ui/src/components/ui/badge/index.ts';

	interface Props {
		closedAt?: number | null;
		banned: boolean;
		emailVerified?: boolean;
		testId?: string;
	}

	let { closedAt, banned, emailVerified, testId }: Props = $props();
</script>

{#if typeof closedAt === 'number'}
	<Badge variant="secondary" data-testid={testId}>
		<T keyName="admin.users.closed" />
	</Badge>
{:else if banned}
	<Badge variant="destructive" data-testid={testId}>
		<T keyName="admin.users.banned" />
	</Badge>
{:else if emailVerified}
	<Badge variant="bordered-success" data-testid={testId}>
		<T keyName="admin.users.verified" />
	</Badge>
{:else}
	<Badge variant="outline" data-testid={testId}>
		<T keyName="admin.users.unverified" />
	</Badge>
{/if}
