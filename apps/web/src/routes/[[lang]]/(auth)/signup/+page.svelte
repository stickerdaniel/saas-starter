<script lang="ts">
	import { onDestroy } from 'svelte';
	import * as v from 'valibot';
	import { authClient } from '#lib/auth-client.js';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { useQuery } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthGate from '../AuthGate.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import { redirectParamsSchema } from '#lib/schemas/auth.js';
	import { signUpSchema } from '../signin/schema.js';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { getLanguage } from '@repo/product-config/src/i18n/languages.ts';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { getTranslate } from '@tolgee/svelte';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { authFlowContext } from '#lib/hooks/auth-flow.svelte.ts';
	import {
		type PendingOAuthProvider,
		lastSuccessfulAuthMethod,
		beginOAuth,
		clearPendingOAuthProvider,
		clearLastSuccessfulAuthMethod,
		type LastAuthMethod
	} from '#lib/hooks/last-auth-method.svelte.ts';
	import { getAuthErrorKey, getOAuthCallbackErrorKey } from '#lib/utils/auth-messages.js';
	import { authPageURL, oauthErrorCallbackURL, safeAuthDestination } from '#lib/utils/url.js';
	import SignUpForm from '../signin/SignUpForm.svelte';
	import VerificationStep from '../signin/VerificationStep.svelte';
	import { useSearchParams } from 'runed/kit';

	let { data } = $props();

	const { t } = getTranslate();
	const auth = useAuth();
	// No debounce. The only writes this page makes are the callback-error
	// parameters below, and they have to leave the address bar before anything
	// reads `location.href`. Analytics captures its first pageview on the
	// earliest user interaction, which easily beats a delayed navigation.
	const params = useSearchParams(redirectParamsSchema, {
		pushHistory: false
	});
	const oauthProviders = useQuery(api.capabilities.getAvailableOAuthProviders, {}, () => ({
		initialData: data.oauthProviders
	}));

	const hasOAuthAuth = $derived(
		Boolean(oauthProviders.data?.google || oauthProviders.data?.github)
	);
	const signinLinkSearch = $derived(
		params.redirectTo ? `?redirectTo=${encodeURIComponent(params.redirectTo)}` : ''
	);
	const signinHref = $derived(resolve(localizedHref('/signin') + signinLinkSearch));

	let isLoading = $state(false);
	// Seeded from the page URL for the same reason sign-in is: `useSearchParams`
	// is empty during SSR, so the first render would carry no message.
	let formError = $state(getOAuthCallbackErrorKey(page.url.searchParams.get('error')) ?? '');
	let verificationStep = $state<{ email: string } | null>(null);
	let lastValidSignUpSubmission = $state<string | null>(null);
	// A visitor may follow a link, such as the one to sign-in, while an OAuth start runs.
	let left = false;
	onDestroy(() => {
		left = true;
	});

	const id = $props.id();

	const authFlow = authFlowContext.get();
	// Initialize once from the shared auth-flow email; the input owns it afterward
	let signUpData = $state({ name: '', email: authFlow.email, password: '' });
	let signUpErrors = $state<Record<string, string[]>>({});

	function isLastUsedAuthMethod(method: LastAuthMethod): boolean {
		return lastSuccessfulAuthMethod.current === method;
	}

	const signUpTotalSteps = 4;
	const signUpValidation = $derived.by(() => {
		const result = v.safeParse(signUpSchema, {
			name: signUpData.name,
			email: signUpData.email,
			_password: signUpData.password
		});
		const invalidFields = new Set<string>(
			result.success
				? []
				: result.issues
						.map((issue) => issue.path?.[0]?.key)
						.filter((key): key is string => typeof key === 'string')
		);
		return {
			isNameValid: !invalidFields.has('name'),
			isEmailValid: !invalidFields.has('email'),
			isPasswordValid: !invalidFields.has('_password')
		};
	});
	const signUpSubmissionToken = $derived(
		`${signUpData.name}\u0000${signUpData.email}\u0000${signUpData.password}`
	);
	const signUpCompletedSteps = $derived(
		(signUpValidation.isNameValid ? 1 : 0) +
			(signUpValidation.isEmailValid ? 1 : 0) +
			(signUpValidation.isPasswordValid ? 1 : 0) +
			(lastValidSignUpSubmission === signUpSubmissionToken ? 1 : 0)
	);
	const signUpProgress = $derived((signUpCompletedSteps / signUpTotalSteps) * 100);

	// Sync email changes to the shared auth-flow state
	$effect(() => {
		if (signUpData.email) {
			authFlow.email = signUpData.email;
		}
	});

	// Redirect when authenticated (but not during verification step)
	$effect(() => {
		if (auth.isAuthenticated && !verificationStep) {
			const destination = safeAuthDestination(params.redirectTo, localizedHref('/app'));
			window.location.href = destination;
		}
	});

	function validateSignUp(): boolean {
		const dataForValidation = {
			name: signUpData.name,
			email: signUpData.email,
			_password: signUpData.password
		};
		const result = v.safeParse(signUpSchema, dataForValidation);
		if (!result.success) {
			const errors: Record<string, string[]> = {};
			for (const issue of result.issues) {
				const path = issue.path?.[0]?.key as string;
				const fieldName = path === '_password' ? 'password' : path;
				if (!errors[fieldName]) errors[fieldName] = [];
				errors[fieldName].push(issue.message);
			}
			signUpErrors = errors;
			return false;
		}
		signUpErrors = {};
		return true;
	}

	async function handleSignUp(e: Event) {
		e.preventDefault();
		if (!validateSignUp()) {
			lastValidSignUpSubmission = null;
			return;
		}
		lastValidSignUpSubmission = signUpSubmissionToken;

		isLoading = true;

		try {
			let failed = false;
			const finalDestination = safeAuthDestination(params.redirectTo, localizedHref('/app'));
			// Narrowed for the same reason the sign-in callback is, and it matters
			// more here: a rejected callback URL fails the sign-up call outright,
			// so an unlucky destination would stop an account being created at all.
			const callbackURL = authPageURL(localizedHref('/email-verified'), finalDestination);
			await authClient.signUp.email(
				{
					email: signUpData.email,
					password: signUpData.password,
					name: signUpData.name,
					locale: getLanguage(page.params.lang).code,
					callbackURL
				},
				{
					onSuccess: () => {
						haptic.trigger('success');
						clearLastSuccessfulAuthMethod();
						clearPendingOAuthProvider();
						formError = '';
						verificationStep = { email: signUpData.email };
					},
					onError: (ctx) => {
						failed = true;
						lastValidSignUpSubmission = null;
						haptic.trigger('error');
						formError = getAuthErrorKey(ctx.error, 'auth.messages.signup_failed');
					}
				}
			);
			if (failed) {
				lastValidSignUpSubmission = null;
			}
		} catch (error) {
			console.error('[SignUp] Registration error:', error);
			lastValidSignUpSubmission = null;
			formError = 'auth.messages.signup_failed';
		} finally {
			isLoading = false;
		}
	}

	async function handleOAuth(provider: PendingOAuthProvider) {
		haptic.trigger('light');
		isLoading = true;
		formError = '';
		beginOAuth(provider);

		let failure: unknown = null;
		try {
			// A refused start, such as a 400 or 503, resolves with `error`; only a
			// network failure throws. On success Better Auth's client navigates to
			// the provider by itself.
			const { error } = await authClient.signIn.social(
				{
					provider,
					callbackURL: authPageURL(
						localizedHref('/signin'),
						safeAuthDestination(params.redirectTo, localizedHref('/app'))
					),
					// Without this the callback reports a failure to Better Auth's default
					// error URL, which is the marketing homepage in production.
					errorCallbackURL: oauthErrorCallbackURL(localizedHref('/signup'), params.redirectTo)
				},
				{
					// Better Auth's redirect plugin navigates before this call returns. Per-call
					// hooks run ahead of it, so a page the visitor already left turns it off here.
					onSuccess: (ctx) => {
						if (left) ctx.data.redirect = false;
					}
				}
			);
			failure = error;
		} catch (error) {
			failure = error;
		}
		// The pending provider is shared with the page the visitor moved on to,
		// which may have started its own attempt.
		if (left) return;
		if (failure) {
			clearPendingOAuthProvider();
			console.error(`[SignUp] OAuth ${provider} error:`, failure);
			formError = 'auth.messages.oauth_failed';
		}
		isLoading = false;
	}

	// A callback failure comes back as a URL parameter, since the page that
	// started the flow is gone by the time the provider answers.
	$effect(() => {
		const errorKey = getOAuthCallbackErrorKey(params.error);
		if (!errorKey) return;
		formError = errorKey;
		clearPendingOAuthProvider();
		// One write, so the URL is rewritten once rather than twice.
		params.update({ error: '', error_description: '' });
	});
</script>

<SEOHead
	title={$t('meta.auth.signup.title')}
	description={$t('meta.auth.signup.description')}
	noindex
/>

<AuthPanel transition legal>
	<AuthGate>
		{#if verificationStep}
			<VerificationStep email={verificationStep.email} {formError} backHref={signinHref} />
		{:else}
			<SignUpForm
				{id}
				{signUpData}
				{signUpErrors}
				{formError}
				{isLoading}
				{signUpProgress}
				{hasOAuthAuth}
				oauthProviders={oauthProviders.data}
				redirectTo={params.redirectTo}
				{isLastUsedAuthMethod}
				onSubmit={handleSignUp}
				onOAuth={handleOAuth}
			/>
		{/if}
	</AuthGate>
</AuthPanel>
