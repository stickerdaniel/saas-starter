<script lang="ts">
	import { useCustomer } from '@stickerdaniel/convex-autumn-svelte/sveltekit';
	import { getTranslate } from '@tolgee/svelte';
	import { onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	const CUSTOMER_RELOADS = 5;
	const RELOAD_DELAY_MS = 2000;

	const autumn = useCustomer();
	const { t } = getTranslate();

	const returned = $derived(page.url.searchParams.has('upgraded'));
	const isPro = $derived(autumn.customer?.products?.some((p) => p.id === 'pro') ?? false);

	let phase = $state<'idle' | 'checking' | 'announced'>('idle');
	let timer: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;

	onDestroy(() => {
		destroyed = true;
		clearTimeout(timer);
	});

	async function announce(): Promise<void> {
		for (let reload = 0; !isPro && reload < CUSTOMER_RELOADS; reload++) {
			await new Promise<void>((done) => (timer = setTimeout(done, RELOAD_DELAY_MS)));
			await autumn.refetch();
			if (destroyed) return;
		}

		if (isPro) {
			const aiMessages = autumn.customer?.features?.ai_chat_messages;
			const left = aiMessages?.included_usage === 'inf' ? undefined : aiMessages?.balance;
			toast.success($t('billing.upgrade.done'), {
				description:
					typeof left === 'number'
						? $t('billing.upgrade.ai_messages_left', { count: left })
						: undefined
			});
		} else {
			toast.info($t('billing.upgrade.pending'), { duration: 10_000 });
		}
		phase = 'announced';
	}

	$effect(() => {
		if (!returned || phase !== 'idle') return;
		phase = 'checking';
		void announce();
	});

	$effect(() => {
		if (!returned || phase !== 'announced') return;
		const url = new URL(page.url.href);
		url.searchParams.delete('upgraded');
		void goto(resolve(url.pathname + url.search + url.hash), { reset: false, replace: true });
	});
</script>
