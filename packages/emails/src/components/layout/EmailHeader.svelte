<script lang="ts">
	import { Section, Row, Column, Img, Text } from '@better-svelte-email/components';
	import { cn } from '@repo/ui/src/utils.ts';
	import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';

	let {
		appName = LEGAL_CONFIG.brandName,
		class: className
	}: {
		appName?: string;
		class?: string;
	} = $props();
</script>

<Section class={cn('mb-8', className)}>
	<Row>
		<Column align="left" class="px-6">
			<Img
				src="__BASEURL__/logo-email.png"
				width="28"
				height="28"
				alt={`${appName} Logo`}
				class="my-0 mr-2 inline-block align-middle"
			/>
			<Text class="my-0 inline-block align-middle text-xl font-bold text-black dark:text-zinc-50">
				{appName}
			</Text>
		</Column>
	</Row>
</Section>
