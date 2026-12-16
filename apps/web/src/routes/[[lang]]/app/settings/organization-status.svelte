<script lang="ts">
	import { T } from '@tolgee/svelte';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import { Skeleton } from '@repo/ui/src/components/ui/skeleton/index.ts';

	let { status }: { status: 'loading' | 'failed' } = $props();
</script>

{#if status === 'failed'}
	<Card.Root>
		<Card.Content>
			<p role="alert" class="text-muted-foreground">
				<T keyName="settings.organization.load_failed" />
			</p>
		</Card.Content>
	</Card.Root>
{:else}
	<div role="status" class="space-y-6">
		<span class="sr-only"><T keyName="settings.organization.loading" /></span>
		<Skeleton class="h-36 w-full" />
		<Skeleton class="h-36 w-full" />
	</div>
{/if}
