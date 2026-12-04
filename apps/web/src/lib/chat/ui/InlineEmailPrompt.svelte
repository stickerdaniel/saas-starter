<script lang="ts">
	import * as v from 'valibot';
	import * as InputGroup from '@repo/ui/src/components/ui/input-group/index.ts';
	import * as Tooltip from '@repo/ui/src/components/ui/tooltip/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import BellOffIcon from '@lucide/svelte/icons/bell-off';
	import { watch } from 'runed';
	import { toast } from 'svelte-sonner';
	import { emailSchema } from '#lib/schemas/auth.js';
	import { getTranslate } from '@tolgee/svelte';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';

	const { t } = getTranslate();

	let {
		currentEmail = '',
		isEmailPending = false,
		defaultEmail = '',
		onSubmitEmail
	}: {
		/** Currently saved notification email from thread */
		currentEmail?: string;
		/** True while email mutation is in flight (green check hidden until confirmed) */
		isEmailPending?: boolean;
		/** Fallback email (e.g., from logged-in user) */
		defaultEmail?: string;
		onSubmitEmail: (email: string) => Promise<void>;
	} = $props();

	// Initialize with saved email, fallback to default, or empty
	// Intentionally seed local state; external currentEmail changes are synced below.
	// svelte-ignore state_referenced_locally
	let email = $state(currentEmail || defaultEmail || '');
	let isSubmitting = $state(false);

	// Local optimistic state - allows immediate UI feedback before Convex query propagates
	// null = use currentEmail, true = optimistically subscribed, false = optimistically unsubscribed
	let optimisticSubscribed = $state<boolean | null>(null);

	// Sync email only when currentEmail prop actually changes externally
	watch(
		() => currentEmail,
		(curr) => {
			// External change (e.g., switching threads or Convex query update) - sync to new value
			// Use empty string if currentEmail is empty (don't fall back to defaultEmail after unsubscribe)
			email = curr || '';
			// Clear optimistic state - real value has arrived
			optimisticSubscribed = null;
		},
		{ lazy: true }
	);

	const isValidEmail = $derived(v.safeParse(emailSchema, email.trim()).success);

	// Check if email has changed from the saved value
	const hasChanges = $derived(email.trim() !== (currentEmail || ''));

	// Is user currently subscribed - use local optimistic state if set, otherwise use server state
	const isSubscribed = $derived(optimisticSubscribed ?? !!currentEmail);

	// Show green check only when subscribed AND server has confirmed (not pending, no local optimistic override)
	const showConfirmed = $derived(
		!!currentEmail && !isEmailPending && optimisticSubscribed === null
	);

	// Can subscribe: valid email AND email has changed from saved value
	const canSubscribe = $derived(isValidEmail && hasChanges);

	async function handleSubmit() {
		if (!canSubscribe || isSubmitting) return;

		// Optimistic: immediately show subscribed state
		optimisticSubscribed = true;
		isSubmitting = true;

		try {
			await onSubmitEmail(email.trim());
		} catch {
			// Rollback optimistic state and tell the user; a silent revert
			// looks like the subscription just undid itself
			optimisticSubscribed = null;
			haptic.trigger('error');
			toast.error($t('chat.email.save_failed'));
		} finally {
			isSubmitting = false;
		}
	}

	function handleKeyDown(e: KeyboardEvent) {
		// Enter that confirms an IME candidate must not subscribe. Safari fires that
		// keydown after compositionend, so only keyCode 229 marks it there.
		if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
		if (canSubscribe) void handleSubmit();
	}

	async function handleUnsubscribe() {
		if (isSubmitting) return;

		// Optimistic: immediately show unsubscribed state (enables input)
		optimisticSubscribed = false;
		email = '';
		isSubmitting = true;

		try {
			await onSubmitEmail('');
		} catch {
			// Rollback optimistic state and tell the user the unsubscribe failed
			optimisticSubscribed = null;
			email = currentEmail || '';
			haptic.trigger('error');
			toast.error($t('chat.email.unsubscribe_failed'));
		} finally {
			isSubmitting = false;
		}
	}
</script>

<div class="mt-3 flex w-full max-w-sm items-center gap-2">
	<InputGroup.Root>
		<InputGroup.Input
			type="email"
			placeholder={$t('chat.email.placeholder')}
			bind:value={email}
			disabled={isSubscribed}
			onkeydown={handleKeyDown}
		/>
		{#if showConfirmed}
			<InputGroup.Addon align="inline-end">
				<CircleCheckIcon class="h-4 w-4 text-success" />
			</InputGroup.Addon>
		{/if}
	</InputGroup.Root>

	{#if isSubscribed}
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="outline"
						size="icon"
						onclick={handleUnsubscribe}
						disabled={isSubmitting}
						aria-label={$t('chat.email.unsubscribe_tooltip')}
					>
						<BellOffIcon class="h-4 w-4" />
					</Button>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content class="z-250">
				{$t('chat.email.unsubscribe_tooltip')}
			</Tooltip.Content>
		</Tooltip.Root>
	{:else}
		<Button variant="outline" onclick={handleSubmit} disabled={!canSubscribe || isSubmitting}>
			{$t('chat.email.subscribe_button')}
		</Button>
	{/if}
</div>
