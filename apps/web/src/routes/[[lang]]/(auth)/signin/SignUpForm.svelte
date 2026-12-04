<script lang="ts">
	import { onMount } from 'svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { resolve } from '$app/paths';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { PASSWORD_MIN_LENGTH } from './schema.js';
	import AuthHomeLogo from '#lib/components/auth/auth-home-logo.svelte';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { LoadingBar } from '@repo/ui/src/components/ui/loading-bar/index.ts';
	import * as Password from '@repo/ui/src/components/ui/password/index.ts';
	import { translateFormError, translateValidationErrors } from '#lib/utils/validation-i18n.js';
	import OAuthButtons from './OAuthButtons.svelte';
	import type { LastAuthMethod, PendingOAuthProvider } from '#lib/hooks/last-auth-method.svelte.ts';

	type Props = {
		id: string;
		signUpData: {
			name: string;
			email: string;
			password: string;
		};
		signUpErrors: Record<string, string[]>;
		formError: string;
		isLoading: boolean;
		signUpProgress: number;
		hasOAuthAuth: boolean;
		oauthProviders:
			| {
					google?: boolean;
					github?: boolean;
			  }
			| undefined;
		redirectTo: string | undefined;
		isLastUsedAuthMethod: (method: LastAuthMethod) => boolean;
		onSubmit: (event: SubmitEvent) => void | Promise<void>;
		onOAuth: (provider: PendingOAuthProvider) => void | Promise<void>;
	};

	let {
		id,
		signUpData,
		signUpErrors,
		formError,
		isLoading,
		signUpProgress,
		hasOAuthAuth,
		oauthProviders,
		redirectTo,
		isLastUsedAuthMethod,
		onSubmit,
		onOAuth
	}: Props = $props();

	const { t } = getTranslate();
	let hydrated = $state(false);
	const isFormDisabled = $derived(isLoading || !hydrated);

	const hasNameError = $derived((signUpErrors.name?.length ?? 0) > 0);
	const hasEmailError = $derived((signUpErrors.email?.length ?? 0) > 0);
	const hasPasswordError = $derived((signUpErrors.password?.length ?? 0) > 0);

	const passwordParams = {
		'validation.password.min_length': { count: PASSWORD_MIN_LENGTH }
	};

	onMount(() => {
		hydrated = true;
	});

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		void onSubmit(event);
	}
</script>

<form onsubmit={handleSubmit} novalidate class="min-h-96">
	<LoadingBar
		value={signUpProgress}
		mode={isLoading ? 'loading' : 'progress'}
		showBackground={false}
		variant="edge"
	/>
	<div class="p-6 md:p-8">
		<AuthHomeLogo />
		<Field.Group>
			<div class="flex flex-col gap-2">
				<h1 class="text-2xl font-bold">
					<T keyName="auth.signup.title" defaultValue="Create an account" />
				</h1>
				<p class="text-balance text-muted-foreground">
					<T keyName="auth.signup.description" defaultValue="Enter your details to get started" />
				</p>
			</div>
			<Field.Field>
				<Field.Label for="name-{id}">
					<T keyName="auth.signin.name_label" defaultValue="Name" />
				</Field.Label>
				<Input
					id="name-{id}"
					name="name"
					data-testid="signup-name-input"
					type="text"
					autocomplete="name"
					placeholder={$t('settings.account.name.placeholder')}
					disabled={isFormDisabled}
					aria-invalid={hasNameError ? 'true' : undefined}
					aria-describedby={hasNameError ? `name-${id}-error` : undefined}
					bind:value={signUpData.name}
				/>
				<Field.Error
					id="name-{id}-error"
					errors={translateValidationErrors(signUpErrors.name, $t)}
				/>
			</Field.Field>
			<Field.Field>
				<Field.Label for="signup-email-{id}">
					<T keyName="auth.signin.email_label" />
				</Field.Label>
				<Input
					id="signup-email-{id}"
					name="username"
					data-testid="signup-email-input"
					type="email"
					autocomplete="username"
					placeholder="m@example.com"
					disabled={isFormDisabled}
					aria-invalid={hasEmailError ? 'true' : undefined}
					aria-describedby={hasEmailError ? `signup-email-${id}-error` : undefined}
					bind:value={signUpData.email}
				/>
				<Field.Error
					id="signup-email-{id}-error"
					errors={translateValidationErrors(signUpErrors.email, $t)}
				/>
			</Field.Field>
			<Field.Field>
				<Field.Label for="signup-password-{id}">
					<T keyName="auth.signin.password_label" />
				</Field.Label>
				<Password.Root>
					<Password.Input
						id="signup-password-{id}"
						name="password"
						data-testid="signup-password-input"
						autocomplete="new-password"
						disabled={isFormDisabled}
						invalid={hasPasswordError}
						aria-describedby={hasPasswordError ? `signup-password-${id}-error` : undefined}
						bind:value={signUpData.password}
					>
						<Password.ToggleVisibility />
					</Password.Input>
					<Password.Strength />
				</Password.Root>
				<Field.Error
					id="signup-password-{id}-error"
					data-testid="signup-password-error"
					errors={translateValidationErrors(signUpErrors.password, $t, passwordParams)}
				/>
			</Field.Field>
			<Field.Error errors={translateFormError(formError, $t)} data-testid="auth-error" />
			<Field.Field>
				<Button type="submit" class="w-full" disabled={isFormDisabled} data-testid="signup-button">
					{#if isLoading}
						<T keyName="auth.signin.button_signup_loading" />
					{:else}
						<T keyName="auth.signin.button_signup" />
					{/if}
				</Button>
			</Field.Field>
			{#if hasOAuthAuth}
				<Field.Separator surface="card">
					<T keyName="auth.signin.or_continue_with" />
				</Field.Separator>
				<Field.Field>
					<OAuthButtons
						mode="signup"
						providers={oauthProviders}
						isLoading={isFormDisabled}
						showPasskey={false}
						enabledProviderCount={(oauthProviders?.google ? 1 : 0) +
							(oauthProviders?.github ? 1 : 0)}
						{isLastUsedAuthMethod}
						{onOAuth}
					/>
				</Field.Field>
			{/if}
			<Field.Description class="text-center">
				<T keyName="auth.signup.has_account" defaultValue="Already have an account?" />
				<a
					href={resolve(
						localizedHref('/signin') +
							(redirectTo ? `?redirectTo=${encodeURIComponent(redirectTo)}` : '')
					)}
					class="underline underline-offset-4"
				>
					<T keyName="auth.signup.link_signin" defaultValue="Sign in" />
				</a>
			</Field.Description>
		</Field.Group>
	</div>
</form>
