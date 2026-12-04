<script lang="ts">
	import { T, getTranslate } from '@tolgee/svelte';
	import AuthHomeLogo from '#lib/components/auth/auth-home-logo.svelte';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import { LoadingBar } from '@repo/ui/src/components/ui/loading-bar/index.ts';
	import { translateFormError } from '#lib/utils/validation-i18n.js';

	type Props = {
		email: string;
		formError: string;
		backHref: string;
	};

	let { email, formError, backHref }: Props = $props();

	const { t } = getTranslate();
</script>

<div class="min-h-96" data-testid="signup-verification-step">
	<LoadingBar value={100} mode="progress" showBackground={false} variant="edge" />
	<div class="flex h-full flex-col justify-center p-6 md:p-8">
		<AuthHomeLogo />
		<Field.Group>
			<div class="flex flex-col gap-2">
				<h1 class="text-2xl font-bold">
					<T keyName="auth.verification.title" />
				</h1>
				<p class="text-balance text-muted-foreground">
					<T keyName="auth.verification.description" />
				</p>
			</div>
			<Field.Field>
				<p class="text-sm text-muted-foreground selectable">
					<T keyName="auth.verification.sent_to" params={{ email }} />
				</p>
			</Field.Field>
			<Field.Field>
				<p class="text-sm text-muted-foreground">
					<T keyName="auth.verification.check_email" />
				</p>
			</Field.Field>
			{#if formError}
				<Field.Field>
					<Field.Error errors={translateFormError(formError, $t)} />
				</Field.Field>
			{/if}
			<Field.Field>
				<Button href={backHref} variant="ghost" class="w-full">
					<T keyName="auth.verification.button_back" />
				</Button>
			</Field.Field>
		</Field.Group>
	</div>
</div>
