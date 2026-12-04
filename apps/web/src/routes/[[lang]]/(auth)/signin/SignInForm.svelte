<script lang="ts">
	import { onMount } from 'svelte';
	import { T, getTranslate } from '@tolgee/svelte';
	import { resolve } from '$app/paths';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { authPageURL } from '#lib/utils/url.js';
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
		signInData: {
			email: string;
			password: string;
		};
		signInErrors: Record<string, string[]>;
		formError: string;
		isLoading: boolean;
		signInProgress: number;
		hasAlternativeAuth: boolean;
		enabledProviderCount: number;
		oauthProviders:
			| {
					google?: boolean;
					github?: boolean;
			  }
			| undefined;
		/** Already narrowed by the page; empty when no usable value arrived. */
		redirectTo: string;
		/** Where a visitor who is already signed in can go on to; empty for everyone else. */
		resumeHref: string;
		termsLink: HTMLAnchorElement | null;
		isLastUsedAuthMethod: (method: LastAuthMethod) => boolean;
		onSubmit: (event: SubmitEvent) => void | Promise<void>;
		onOAuth: (provider: PendingOAuthProvider) => void | Promise<void>;
		onPasskey: () => void | Promise<void>;
	};

	let {
		id,
		signInData = $bindable(),
		signInErrors,
		formError,
		isLoading,
		signInProgress,
		hasAlternativeAuth,
		enabledProviderCount,
		oauthProviders,
		redirectTo,
		resumeHref,
		termsLink,
		isLastUsedAuthMethod,
		onSubmit,
		onOAuth,
		onPasskey
	}: Props = $props();

	const { t } = getTranslate();

	const hasEmailError = $derived((signInErrors.email?.length ?? 0) > 0);
	const hasPasswordError = $derived((signInErrors.password?.length ?? 0) > 0);

	// Both links forward the destination. The forgot-password link used to lose it.
	const forgotPasswordHref = $derived(authPageURL(localizedHref('/forgot-password'), redirectTo));
	const signUpHref = $derived(authPageURL(localizedHref('/signup'), redirectTo));

	let hydrated = $state(false);
	let forgotPasswordLink = $state<HTMLAnchorElement | null>(null);
	let signUpLink = $state<HTMLAnchorElement | null>(null);
	const isFormDisabled = $derived(isLoading || !hydrated);

	onMount(() => {
		hydrated = true;
	});

	function handleSignUpLinkKeydown(event: KeyboardEvent) {
		if (event.key !== 'Tab' || event.shiftKey || !forgotPasswordLink) return;
		event.preventDefault();
		forgotPasswordLink.focus();
	}

	function handleForgotPasswordKeydown(event: KeyboardEvent) {
		if (event.key !== 'Tab') return;
		if (event.shiftKey && signUpLink) {
			event.preventDefault();
			signUpLink.focus();
			return;
		}
		if (!event.shiftKey && termsLink) {
			event.preventDefault();
			termsLink.focus();
		}
	}

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		void onSubmit(event);
	}
</script>

<form onsubmit={handleSubmit} novalidate class="min-h-96">
	<LoadingBar
		value={signInProgress}
		mode={isLoading ? 'loading' : 'progress'}
		showBackground={false}
		variant="edge"
	/>
	<div class="p-6 md:p-8">
		<AuthHomeLogo />
		<Field.Group>
			<div class="flex flex-col gap-2">
				<h1 class="text-2xl font-bold">
					<T keyName="auth.signin.title" />
				</h1>
				<p class="text-balance text-muted-foreground">
					<T keyName="auth.signin.description" />
				</p>
			</div>
			<Field.Field>
				<Field.Label for="email-{id}"><T keyName="auth.signin.email_label" /></Field.Label>
				<Input
					id="email-{id}"
					name="username"
					data-testid="email-input"
					type="email"
					autocomplete="username"
					placeholder="m@example.com"
					disabled={isFormDisabled}
					aria-invalid={hasEmailError ? 'true' : undefined}
					aria-describedby={hasEmailError ? `email-${id}-error` : undefined}
					bind:value={signInData.email}
				/>
				<Field.Error
					id="email-{id}-error"
					errors={translateValidationErrors(signInErrors.email, $t)}
				/>
			</Field.Field>
			<Field.Field>
				<div class="flex items-center">
					<Field.Label for="password-{id}">
						<T keyName="auth.signin.password_label" />
					</Field.Label>
					<a
						bind:this={forgotPasswordLink}
						href={resolve(forgotPasswordHref)}
						data-testid="signin-forgot-password-link"
						tabindex="-1"
						onkeydown={handleForgotPasswordKeydown}
						class="ms-auto text-sm text-muted-foreground underline-offset-2 hover:underline active:translate-y-px"
					>
						<T keyName="auth.signin.forgot_password" />
					</a>
				</div>
				<Password.Root>
					<Password.Input
						id="password-{id}"
						name="password"
						data-testid="password-input"
						autocomplete="current-password"
						disabled={isFormDisabled}
						invalid={hasPasswordError}
						aria-describedby={hasPasswordError ? `password-${id}-error` : undefined}
						bind:value={signInData.password}
					>
						<Password.ToggleVisibility />
					</Password.Input>
				</Password.Root>
				<Field.Error
					id="password-{id}-error"
					errors={translateValidationErrors(signInErrors.password, $t)}
				/>
			</Field.Field>
			<Field.Error errors={translateFormError(formError, $t)} data-testid="auth-error" />
			{#if resumeHref}
				<Field.Field>
					<!-- A plain link, so it continues before hydration and without JavaScript.
					     The destination is validated and used verbatim: resolve() would read
					     brackets or slashes in its query as route syntax. -->
					<Button href={resumeHref} variant="outline" class="w-full">
						<T keyName="auth.signin.button_resume" />
					</Button>
				</Field.Field>
			{/if}
			<Field.Field>
				<Button type="submit" class="w-full" disabled={isFormDisabled} data-testid="signin-button">
					{#if isLoading}
						<T keyName="auth.signin.button_signin_loading" />
					{:else}
						<T keyName="auth.signin.button_signin" />
					{/if}
				</Button>
			</Field.Field>
			{#if hasAlternativeAuth}
				<Field.Separator surface="card">
					<T keyName="auth.signin.or_continue_with" />
				</Field.Separator>
				<Field.Field>
					<OAuthButtons
						mode="signin"
						providers={oauthProviders}
						isLoading={isFormDisabled}
						showPasskey={true}
						{enabledProviderCount}
						{isLastUsedAuthMethod}
						{onOAuth}
						{onPasskey}
					/>
				</Field.Field>
			{/if}
			<Field.Description class="text-center">
				<T keyName="auth.signin.no_account" defaultValue="Don't have an account?" />
				<a
					bind:this={signUpLink}
					href={resolve(signUpHref)}
					onkeydown={handleSignUpLinkKeydown}
					class="underline underline-offset-4"
				>
					<T keyName="auth.signin.link_signup" defaultValue="Sign up" />
				</a>
			</Field.Description>
		</Field.Group>
	</div>
</form>
