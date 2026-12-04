<script lang="ts">
	import { onMount } from 'svelte';
	import * as v from 'valibot';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthGate from '../AuthGate.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import AuthHomeLogo from '#lib/components/auth/auth-home-logo.svelte';
	import { LoadingBar } from '@repo/ui/src/components/ui/loading-bar/index.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import { authClient } from '#lib/auth-client.js';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { authPageURL } from '#lib/utils/url.js';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { T, getTranslate } from '@tolgee/svelte';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { forgotPasswordSchema } from './schema.js';
	import { slide } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { authFlowContext } from '#lib/hooks/auth-flow.svelte.ts';
	import { getAuthErrorKey } from '#lib/utils/auth-messages.js';
	import { translateValidationErrors } from '#lib/utils/validation-i18n.js';

	const { t } = getTranslate();
	const auth = useAuth();

	let hydrated = $state(false);
	let isLoading = $state(false);
	let message = $state<string | null>(null);
	let formError = $state<string | null>(null);
	let lastValidSubmission = $state<string | null>(null);

	const id = $props.id();

	/**
	 * Read the destination from the page URL so the back link carries it on the
	 * first render. It remains untrusted until `authPageURL` narrows it.
	 *
	 * The reset callback is the reset page, not the destination: Better Auth adds
	 * `?token=` there, and that belongs in the form rather than on the deep link.
	 */
	const rawDestination = $derived(page.url.searchParams.get('redirectTo') ?? '');
	const resetCallbackURL = $derived(authPageURL(localizedHref('/reset-password'), rawDestination));
	const signInHref = $derived(authPageURL(localizedHref('/signin'), rawDestination));

	const authFlow = authFlowContext.get();
	// Form data, initialized once from the shared auth-flow email
	let formData = $state({ email: authFlow.email });
	const isFormDisabled = $derived(isLoading || !hydrated);

	// Field errors
	let errors = $state<Record<string, string[]>>({});
	const hasEmailError = $derived((errors.email?.length ?? 0) > 0);
	const totalSteps = 2;
	const validation = $derived.by(() => {
		const result = v.safeParse(forgotPasswordSchema, formData);
		const invalidFields = new Set<string>(
			result.success
				? []
				: result.issues
						.map((issue) => issue.path?.[0]?.key)
						.filter((key): key is string => typeof key === 'string')
		);
		return {
			isEmailValid: !invalidFields.has('email')
		};
	});
	const submissionToken = $derived(formData.email);
	const completedSteps = $derived(
		(validation.isEmailValid ? 1 : 0) + (lastValidSubmission === submissionToken ? 1 : 0)
	);
	const progress = $derived((completedSteps / totalSteps) * 100);

	onMount(() => {
		hydrated = true;
	});

	// Sync email changes back to the shared auth-flow state
	$effect(() => {
		if (formData.email) {
			authFlow.email = formData.email;
		}
	});

	// Redirect when already authenticated
	$effect(() => {
		if (auth.isAuthenticated) {
			window.location.href = localizedHref('/app');
		}
	});

	// An answer names the address it was given ("if an account exists for that
	// address"). Once the field holds a different one, the answer is about
	// something the user is no longer looking at, so it goes with the edit rather
	// than waiting for the next submit, which a validation failure never reaches.
	function clearAnswer() {
		message = null;
		formError = null;
	}

	function validate(): boolean {
		const result = v.safeParse(forgotPasswordSchema, formData);
		if (!result.success) {
			const fieldErrors: Record<string, string[]> = {};
			for (const issue of result.issues) {
				const path = issue.path?.[0]?.key as string;
				if (!fieldErrors[path]) fieldErrors[path] = [];
				fieldErrors[path].push(issue.message);
			}
			errors = fieldErrors;
			return false;
		}
		errors = {};
		return true;
	}

	async function handleSubmit(e: Event) {
		e.preventDefault();
		if (!validate()) {
			lastValidSubmission = null;
			return;
		}
		lastValidSubmission = submissionToken;

		isLoading = true;
		message = null;
		formError = null;

		try {
			const { error: err } = await authClient.requestPasswordReset({
				email: formData.email,
				redirectTo: resetCallbackURL
			});

			if (err) {
				haptic.trigger('error');
				lastValidSubmission = null;
				formError = getAuthErrorKey(err, 'auth.messages.request_reset_failed');
			} else {
				haptic.trigger('success');
				message = 'auth.messages.reset_link_sent';
			}
		} catch (error) {
			console.error('[ForgotPassword] Request error:', error);
			lastValidSubmission = null;
			formError = 'auth.messages.request_reset_failed';
		} finally {
			isLoading = false;
		}
	}
</script>

<SEOHead
	title={$t('meta.auth.forgot_password.title')}
	description={$t('meta.auth.forgot_password.description')}
	noindex
/>

<AuthPanel legal>
	<AuthGate>
		<form onsubmit={handleSubmit} novalidate class="min-h-96">
			<LoadingBar
				value={progress}
				mode={isLoading ? 'loading' : 'progress'}
				showBackground={false}
				variant="edge"
			/>
			<div class="p-6 md:p-8">
				<AuthHomeLogo />
				<Field.Group>
					<div class="flex flex-col gap-2">
						<h1 class="text-2xl font-bold">
							<T keyName="auth.forgot_password.title" defaultValue="Forgot password" />
						</h1>
						<!-- An instruction rather than a promise: this screen cannot know
						     whether a mail will be sent, and the answer below says so. Once
						     an answer exists, whether success or error, the instruction has
						     been carried out and gives way to it. Field validation sets
						     `errors.email` rather than `formError`, so an unsent form keeps
						     its subtitle. -->
						{#if !message && !formError}
							<p
								data-testid="forgot-password-description"
								class="text-balance text-muted-foreground"
							>
								<T
									keyName="auth.forgot_password.description"
									defaultValue="Enter the email address for your account"
								/>
							</p>
						{/if}
					</div>
					{#if formError}
						<div
							data-testid="forgot-password-form-error"
							transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}
							class="rounded-md bg-destructive/10 p-3 text-sm text-destructive selectable"
						>
							<T keyName={formError} />
						</div>
					{/if}
					{#if message}
						<div
							data-testid="forgot-password-success-message"
							transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}
							class="rounded-md bg-success/10 p-3 text-sm text-success"
						>
							<T keyName={message} />
						</div>
					{/if}
					<Field.Field>
						<Field.Label for="email-{id}">
							<T keyName="auth.signin.email_label" defaultValue="Email" />
						</Field.Label>
						<Input
							id="email-{id}"
							name="email"
							data-testid="forgot-password-email-input"
							type="email"
							autocomplete="username"
							placeholder="m@example.com"
							disabled={isFormDisabled}
							aria-invalid={hasEmailError ? 'true' : undefined}
							aria-describedby={hasEmailError ? `email-${id}-error` : undefined}
							bind:value={formData.email}
							oninput={clearAnswer}
						/>
						<Field.Error
							id="email-{id}-error"
							data-testid="forgot-password-email-error"
							errors={translateValidationErrors(errors.email, $t)}
						/>
					</Field.Field>
					<Field.Field>
						<Button
							type="submit"
							data-testid="forgot-password-submit-button"
							class="w-full"
							disabled={isFormDisabled}
						>
							{#if isLoading}
								<T keyName="auth.forgot_password.button_loading" defaultValue="Sending..." />
							{:else}
								<T keyName="auth.forgot_password.button_submit" defaultValue="Send reset link" />
							{/if}
						</Button>
					</Field.Field>
					<Field.Description class="text-center">
						<a
							href={resolve(signInHref)}
							data-testid="forgot-password-back-link"
							class="underline underline-offset-4"
						>
							<T keyName="auth.forgot_password.back_to_signin" defaultValue="Back to sign in" />
						</a>
					</Field.Description>
				</Field.Group>
			</div>
		</form>
	</AuthGate>
</AuthPanel>
