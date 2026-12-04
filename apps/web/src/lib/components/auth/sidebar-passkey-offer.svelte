<script lang="ts">
	import { T, getTranslate } from '@tolgee/svelte';
	import FingerprintIcon from '@lucide/svelte/icons/fingerprint-pattern';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import * as Sidebar from '@repo/ui/src/components/ui/sidebar/index.ts';
	import { translateFormError } from '#lib/utils/validation-i18n.js';
	import type { PasskeyNudgeClaim } from './passkey-enrollment.svelte.ts';

	let { nudge }: { nudge: PasskeyNudgeClaim } = $props();

	const { t } = getTranslate();
	const offer = $derived(nudge.enrollment);
	const id = $props.id();

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		void nudge.create();
	}
</script>

<Card.Root size="sm">
	<Card.Header>
		<Card.Title id="passkey-offer-{id}-title"
			><T keyName="auth.passkey_nudge.inline_title" /></Card.Title
		>
		<Card.Description>
			<T keyName="auth.passkey_nudge.description" />
		</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			onsubmit={handleSubmit}
			novalidate
			aria-labelledby="passkey-offer-{id}-title"
			class="flex flex-col gap-2"
		>
			<Field.Label for="passkey-name-{id}" class="sr-only">
				<T keyName="settings.security.passkey_name_label" />
			</Field.Label>
			<Sidebar.Input
				id="passkey-name-{id}"
				type="text"
				autocomplete="off"
				disabled={offer.busy}
				bind:value={offer.name}
			/>
			<Field.Error errors={translateFormError(offer.error, $t)} />
			<Button type="submit" size="sm" class="w-full" disabled={offer.busy}>
				<FingerprintIcon data-icon="inline-start" />
				<T keyName={offer.busy ? 'auth.passkey_nudge.working' : 'auth.passkey_nudge.create'} />
			</Button>
			<!-- Declining stays a labelled choice: a close X would let the offer read as an ad to
			     dismiss. It defers the offer for this account like "Not now" on the setup page. -->
			<Button
				type="button"
				size="sm"
				variant="ghost"
				class="w-full"
				disabled={offer.busy}
				onclick={() => offer.skip()}
			>
				<T keyName="auth.passkey_nudge.not_now" />
			</Button>
		</form>
	</Card.Content>
</Card.Root>
