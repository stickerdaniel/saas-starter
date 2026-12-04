<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import { Link } from '@better-svelte-email/components';
	import { Separator } from '#lib/emails/components/ui/index.js';
	import { LEGAL_CONFIG, formatPostalAddress } from '@repo/product-config/src/config/legal.ts';

	const currentYear = new Date().getFullYear();
	const legalCompanyName: string = LEGAL_CONFIG.companyName;

	let {
		companyName = legalCompanyName || LEGAL_CONFIG.operatorName,
		address = formatPostalAddress(LEGAL_CONFIG.address),
		class: className,
		...restProps
	}: HTMLAttributes<HTMLDivElement> & {
		companyName?: string;
		address?: string;
	} = $props();
</script>

<div class={className} {...restProps}>
	<Separator class="mb-6" />
	<div class="mb-1 text-left">
		<p class="text-xs text-muted-foreground dark:text-zinc-400">
			Copyright © {currentYear}
			<Link href="__BASEURL__/" class="text-muted-foreground underline dark:text-zinc-400"
				>{companyName}</Link
			> All rights reserved.
		</p>
		<p class="text-xs text-muted-foreground dark:text-zinc-400">{address}</p>
	</div>
</div>
