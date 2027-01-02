<script lang="ts">
	import { onDestroy } from 'svelte';
	import * as v from 'valibot';
	import { authClient } from '#lib/auth-client.js';
	import type { oauthAuthClient } from '#lib/auth-client-oauth.js';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import SEOHead from '#lib/components/SEOHead.svelte';
	import AuthGate from '../AuthGate.svelte';
	import AuthPanel from '#lib/components/auth/auth-panel.svelte';
	import { redirectParamsSchema } from '#lib/schemas/auth.js';
	import { signInSchema } from './schema.js';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { page } from '$app/state';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getTranslate } from '@tolgee/svelte';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { authFlowContext } from '#lib/hooks/auth-flow.svelte.ts';
	import {
		type LastAuthMethod,
		type PendingOAuthProvider,
		lastSuccessfulAuthMethod,
		beginOAuth,
		clearPendingOAuthProvider,
		setLastSuccessfulAuthMethod,
		clearLastSuccessfulAuthMethod
	} from '#lib/hooks/last-auth-method.svelte.ts';
	import {
		getAuthErrorKey,
		getOAuthCallbackErrorKey,
		getPasswordSignInErrorKey,
		getVerificationErrorKey
	} from '#lib/utils/auth-messages.js';
	import {
		FAILED_LINK_PARAM,
		FAILED_RESET_LINK,
		authPageURL,
		oauthErrorCallbackURL,
		resumeErrorCallbackURL,
		safeAuthDestination,
		verificationErrorIn
	} from '#lib/utils/url.js';
	import { claimPasskeyNudge, type PasskeyNudgeUser } from '#lib/utils/passkey-nudge.js';
	import PasskeyOfferPanel from '#lib/components/auth/passkey-offer-panel.svelte';
	import { morphAuthCard } from '#lib/components/auth/auth-card-morph.js';
	import {
		continueAfterEnrollment,
		skipToDestination
	} from '#lib/components/auth/passkey-offer-navigation.js';
	import SignInForm from './SignInForm.svelte';
	import { useSearchParams } from 'runed/kit';

	let { data } = $props();

	/** How long a signed-in visitor waits for the passkey check before continuing without it. */
	const PASSKEY_CHECK_DEADLINE = 6000;

	const { t } = getTranslate();
	const auth = useAuth();
	const client = useConvexClient();
	// Read from the page URL rather than from `params` below, which is empty
	// during SSR, and before the effect that clears it.
	const initialVerificationCode = verificationErrorIn(page.url.searchParams);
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

	/**
	 * Read the destination from the page URL rather than `params`: the links below
	 * belong to the first paint, while `params` is empty during SSR.
	 *
	 * `requestedDestination` stays empty when no usable value arrived so the links
	 * omit the parameter. `finalDestination` is where this page actually navigates.
	 */
	const rawDestination = $derived(page.url.searchParams.get('redirectTo') ?? '');
	const requestedDestination = $derived(safeAuthDestination(rawDestination, ''));
	const finalDestination = $derived(requestedDestination || localizedHref('/app'));

	// Passkey always available on signin, so alternative auth is always shown
	const hasAlternativeAuth = true;
	const enabledProviderCount = $derived(
		(oauthProviders.data?.google ? 1 : 0) + (oauthProviders.data?.github ? 1 : 0) + 1 // passkey
	);

	let isLoading = $state(false);
	const resumesAuthorization = page.url.searchParams.has('sig');
	let authorizationResumed = false;
	const authorizationRedirect = v.object({ url: v.string() });

	/**
	 * Whether this page is holding a visitor who was already signed in when it
	 * loaded, in order to report a link that failed.
	 *
	 * `authPageRedirect` in hooks.server.ts makes that decision on the server and
	 * renders the message. Read once at init rather than derived, because the
	 * effect below clears the parameter it was read from, and a signed-in visitor
	 * would otherwise be sent away the moment the message appeared. It also has
	 * to be the state at load: someone who signs in *on* this page is authorized
	 * afterwards and has to be let through.
	 */
	const heldForVerificationFailure = initialVerificationCode !== null && auth.isAuthenticated;
	/**
	 * The held visitor's failed link was an email-verification link rather than a
	 * password-reset one, which reports the same code and which the hook marks.
	 *
	 * "Request a new one" is the wrong instruction for a signed-in visitor whose
	 * address may already be verified, so they are told they can continue and get
	 * a link to do so. The form stays: the URL says nothing about which account
	 * the link belonged to, so the session proves nothing about it.
	 */
	const heldAfterVerificationLink =
		heldForVerificationFailure &&
		page.url.searchParams.get(FAILED_LINK_PARAM) !== FAILED_RESET_LINK;

	function linkFailureKey(code: string | null | undefined): string | null {
		const key = getVerificationErrorKey(code);
		return key !== null && heldAfterVerificationLink
			? 'auth.messages.invalid_token_signed_in'
			: key;
	}

	/**
	 * Seeded from the page URL rather than from `params`, so the first render
	 * carries the message. `useSearchParams` fills its cache only in the browser
	 * (`if (!this.#options.updateURL || !BROWSER || building) return;` in
	 * runed/dist/utilities/use-search-params), and an `$effect` does not run
	 * during SSR at all, so reading either one here would ship a blank form to a
	 * user whose link just failed and leave it blank for good if hydration never
	 * lands. The rewrite that clears the parameter stays in the effect below,
	 * which is a browser concern and nothing renders from.
	 */
	let formError = $state(
		linkFailureKey(initialVerificationCode) ??
			getOAuthCallbackErrorKey(page.url.searchParams.get('error')) ??
			''
	);
	let lastValidSignInSubmission = $state<string | null>(null);
	let termsLink = $state<HTMLAnchorElement | null>(null);
	let authRedirectStarted = false;
	/** A password sign-in succeeded here; the page continues once Convex has the session. */
	let passwordSignedIn = $state(false);
	let passkeyCheckStarted = false;
	let passkeyOffer = $state<PasskeyNudgeUser | null>(null);
	// A visitor may follow a link, such as the logo, while the passkey check or an OAuth start runs.
	let left = false;
	onDestroy(() => {
		left = true;
	});

	const id = $props.id();

	const authFlow = authFlowContext.get();
	// Initialize once from the shared auth-flow email; the input owns it afterward
	let signInData = $state({ email: authFlow.email, password: '' });
	let signInErrors = $state<Record<string, string[]>>({});

	function isLastUsedAuthMethod(method: LastAuthMethod): boolean {
		return lastSuccessfulAuthMethod.current === method;
	}

	const signInTotalSteps = 3;
	const signInValidation = $derived.by(() => {
		const result = v.safeParse(signInSchema, {
			email: signInData.email,
			_password: signInData.password
		});
		const invalidFields = new Set<string>(
			result.success
				? []
				: result.issues
						.map((issue) => issue.path?.[0]?.key)
						.filter((key): key is string => typeof key === 'string')
		);
		return {
			isEmailValid: !invalidFields.has('email'),
			isPasswordValid: !invalidFields.has('_password')
		};
	});
	const signInSubmissionToken = $derived(`${signInData.email}\u0000${signInData.password}`);
	const signInCompletedSteps = $derived(
		(signInValidation.isEmailValid ? 1 : 0) +
			(signInValidation.isPasswordValid ? 1 : 0) +
			(lastValidSignInSubmission === signInSubmissionToken ? 1 : 0)
	);
	const signInProgress = $derived((signInCompletedSteps / signInTotalSteps) * 100);

	// Sync email changes to the shared auth-flow state
	$effect(() => {
		if (signInData.email) {
			authFlow.email = signInData.email;
		}
	});

	function navigateAfterAuthentication(href: string) {
		if (authRedirectStarted) return;
		authRedirectStarted = true;
		window.location.href = href;
	}

	function redirectAfterAuthentication() {
		navigateAfterAuthentication(finalDestination);
	}

	/**
	 * Decides on the passkey offer with the form still busy. An account that gets it sees it
	 * in this card; every other account goes straight on.
	 */
	async function continueAfterPasswordSignIn() {
		if (passkeyCheckStarted) return;
		passkeyCheckStarted = true;
		const offer = await claimPasskeyNudge(client);
		if (authRedirectStarted || left) return;
		if (offer) morphAuthCard(() => (passkeyOffer = offer));
		else redirectAfterAuthentication();
	}

	function leaveOffer(move: (destination: string) => unknown) {
		if (authRedirectStarted) return;
		authRedirectStarted = true;
		void move(finalDestination);
	}

	// Redirect when authenticated, unless the server kept this visitor here to
	// tell them a link failed. Hydration reaches this within milliseconds of the
	// first paint, so without the guard the message is rendered and navigated
	// away from before it can be read, and the server-side hold buys nothing for
	// any browser that runs JavaScript.
	$effect(() => {
		if (!auth.isAuthenticated) return;
		if (passwordSignedIn) void continueAfterPasswordSignIn();
		else if (!heldForVerificationFailure && !isLoading) redirectAfterAuthentication();
	});

	// Once the session reaches Convex, the auth provider re-runs this page's load and the
	// server forwards a signed-in visitor to the destination with a programmatic navigation.
	// Hold it while the passkey check runs and its offer is up; this page moves on itself.
	beforeNavigate(({ type, cancel }) => {
		if (type !== 'goto') return;
		if ((passwordSignedIn && !authRedirectStarted) || authorizationResumed) cancel();
	});

	// A stalled session or passkey check must not hold a signed-in visitor on the form.
	$effect(() => {
		if (!passwordSignedIn || passkeyOffer) return;
		const deadline = setTimeout(redirectAfterAuthentication, PASSKEY_CHECK_DEADLINE);
		return () => clearTimeout(deadline);
	});

	function validateSignIn(): boolean {
		const dataForValidation = {
			email: signInData.email,
			_password: signInData.password
		};
		const result = v.safeParse(signInSchema, dataForValidation);
		if (!result.success) {
			const errors: Record<string, string[]> = {};
			for (const issue of result.issues) {
				const path = issue.path?.[0]?.key as string;
				const fieldName = path === '_password' ? 'password' : path;
				if (!errors[fieldName]) errors[fieldName] = [];
				errors[fieldName].push(issue.message);
			}
			signInErrors = errors;
			return false;
		}
		signInErrors = {};
		return true;
	}

	async function handleSignIn(e: Event) {
		e.preventDefault();
		if (!validateSignIn()) {
			lastValidSignInSubmission = null;
			return;
		}
		lastValidSignInSubmission = signInSubmissionToken;

		isLoading = true;

		if (resumesAuthorization) {
			await resumeAuthorization(
				(oauth) =>
					oauth.signIn.email(
						{
							email: signInData.email,
							password: signInData.password,
							callbackURL: authPageURL(localizedHref('/signin'), finalDestination)
						},
						{
							onSuccess: (ctx) => {
								ctx.data.redirect = false;
							}
						}
					),
				getPasswordSignInErrorKey,
				null
			);
			return;
		}

		try {
			let failed = false;
			await authClient.signIn.email(
				{
					email: signInData.email,
					password: signInData.password,
					// More than the post-sign-in destination. An unverified account is
					// rejected right here, and Better Auth mints the recovery
					// verification link from this same field, defaulting it to `/` and
					// dropping both the locale and the continuation with it.
					//
					// Carries the destination instead of being it: the callback grammar
					// does not allow a fragment. The detour adds one redirect because an
					// authenticated visitor is forwarded straight to `redirectTo` here.
					callbackURL: authPageURL(localizedHref('/signin'), finalDestination)
				},
				{
					// On success Better Auth's client would follow `callbackURL` by itself and
					// leave before the passkey check. Per-call hooks run ahead of its redirect
					// plugin and share the parsed body, so this page keeps the navigation.
					onSuccess: (ctx) => {
						ctx.data.redirect = false;
					},
					onError: (ctx) => {
						failed = true;
						lastValidSignInSubmission = null;
						haptic.trigger('error');
						formError = getPasswordSignInErrorKey(ctx.error);
					}
				}
			);
			if (!failed) {
				haptic.trigger('success');
				clearLastSuccessfulAuthMethod();
				clearPendingOAuthProvider();
				passwordSignedIn = true;
				return;
			}
		} catch (error) {
			console.error('[SignIn] Login error:', error);
			haptic.trigger('error');
			lastValidSignInSubmission = null;
			formError = 'auth.messages.generic_error';
		} finally {
			// A successful sign-in keeps the form busy until the page has navigated.
			if (!passwordSignedIn) isLoading = false;
		}
	}

	async function resumeAuthorization(
		signIn: (client: typeof oauthAuthClient) => Promise<{ data: unknown; error: unknown }>,
		errorKey: (error: unknown) => string,
		method: LastAuthMethod | null
	) {
		let failure = 'auth.messages.generic_error';
		let url: string | null = null;
		try {
			const { oauthAuthClient } = await import('#lib/auth-client-oauth.js');
			if (left) return;
			const { data, error } = await signIn(oauthAuthClient);
			if (error) failure = errorKey(error);
			else {
				const redirect = v.safeParse(authorizationRedirect, data);
				if (redirect.success) url = redirect.output.url;
			}
		} catch (error) {
			console.error('[SignIn] Authorization resume error:', error);
		}
		if (left) return;
		if (url) {
			haptic.trigger('success');
			if (method) setLastSuccessfulAuthMethod(method);
			else clearLastSuccessfulAuthMethod();
			clearPendingOAuthProvider();
			authorizationResumed = true;
			navigateAfterAuthentication(url);
			return;
		}
		lastValidSignInSubmission = null;
		haptic.trigger('error');
		formError = failure;
		isLoading = false;
	}

	async function handleOAuth(provider: PendingOAuthProvider) {
		haptic.trigger('light');
		isLoading = true;
		formError = '';

		let failure: unknown = null;
		try {
			// A refused start, such as a 400 or 503, resolves with `error`; only a
			// network failure throws. On success Better Auth's client navigates to
			// the provider by itself.
			const signInSocial = resumesAuthorization
				? (await import('#lib/auth-client-oauth.js')).oauthAuthClient.signIn.social
				: authClient.signIn.social;
			if (left) return;
			beginOAuth(provider);
			const { error } = await signInSocial(
				{
					provider,
					callbackURL: authPageURL(localizedHref('/signin'), finalDestination),
					// Without this the callback reports a failure to Better Auth's default
					// error URL, which is the marketing homepage in production.
					//
					// Keep the raw value here: this deliberately uses the broader validation,
					// and the page narrows the destination again when it navigates.
					errorCallbackURL: resumesAuthorization
						? resumeErrorCallbackURL(localizedHref('/signin'), page.url.search)
						: oauthErrorCallbackURL(localizedHref('/signin'), rawDestination)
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
			console.error(`[SignIn] OAuth ${provider} error:`, failure);
			formError = 'auth.messages.oauth_failed';
		}
		isLoading = false;
	}

	/**
	 * The two namespaces that reach this page's `error` parameter, read in the
	 * order that matters: a verification code is not an OAuth code, and the
	 * OAuth reader answers for anything, so asking it first would report an
	 * expired link as a social sign-in failure and send the user back to the
	 * provider that worked.
	 */
	function callbackErrorKey(code: string | null | undefined): string | null {
		return linkFailureKey(code) ?? getOAuthCallbackErrorKey(code);
	}

	// A callback failure comes back as a URL parameter, since the page that
	// started the flow is gone by the time the provider answers. The
	// verification interstitial forwards a failed signup link the same way, and
	// those codes have to be recognised first: they are not OAuth codes, so the
	// fallback below would report a link that expired as a social sign-in
	// failure and send the user back to the provider that worked.
	$effect(() => {
		const errorKey = callbackErrorKey(params.error);
		if (!errorKey) return;
		formError = errorKey;
		clearPendingOAuthProvider();
		// One write, so the URL is rewritten once rather than twice.
		if (resumesAuthorization) {
			const url = new URL(page.url.href);
			for (const key of ['error', 'error_description', FAILED_LINK_PARAM])
				url.searchParams.delete(key);
			void goto(resolve(url.pathname + url.search), { replace: true, reset: false });
		} else params.update({ error: '', error_description: '', [FAILED_LINK_PARAM]: '' });
	});

	async function handlePasskeyLogin() {
		haptic.trigger('light');
		isLoading = true;
		formError = '';

		if (resumesAuthorization) {
			await resumeAuthorization(
				(oauth) =>
					oauth.signIn.passkey(undefined, {
						onSuccess: (ctx) => {
							ctx.data.redirect = false;
						}
					}),
				(error) => getAuthErrorKey(error, 'auth.messages.passkey_failed'),
				'passkey'
			);
			return;
		}

		try {
			const { oauthAuthClient } = await import('#lib/auth-client-oauth.js');
			if (left) return;
			const result = await oauthAuthClient.signIn.passkey();
			if (!result.error) authClient.$store.notify('$sessionSignal');
			if (left) return;
			if (result.error) {
				formError = getAuthErrorKey(result.error, 'auth.messages.passkey_failed');
			} else {
				setLastSuccessfulAuthMethod('passkey');
				clearPendingOAuthProvider();
				// Explicitly, the way password sign-in does. The effect above will
				// not do it for a visitor the server held here to report a failed
				// link, and Better Auth's passkey client navigates nowhere itself,
				// so without this a successful passkey leaves them on the form
				// they just satisfied.
				redirectAfterAuthentication();
			}
		} catch (error) {
			console.error('[SignIn] Passkey login error:', error);
			formError = 'auth.messages.passkey_failed';
		} finally {
			isLoading = false;
		}
	}
</script>

<SEOHead
	title={$t('meta.auth.signin.title')}
	description={$t('meta.auth.signin.description')}
	noindex
/>

{#if passkeyOffer}
	<PasskeyOfferPanel
		user={passkeyOffer}
		oncontinue={() => leaveOffer(skipToDestination)}
		oncreated={() => leaveOffer(continueAfterEnrollment)}
	/>
{:else}
	<AuthPanel transition legal bind:termsLink>
		<AuthGate resumeHref={heldAfterVerificationLink ? finalDestination : ''}>
			<SignInForm
				{id}
				bind:signInData
				{signInErrors}
				{formError}
				{isLoading}
				{signInProgress}
				{hasAlternativeAuth}
				{enabledProviderCount}
				oauthProviders={oauthProviders.data}
				redirectTo={requestedDestination}
				resumeHref={heldAfterVerificationLink ? finalDestination : ''}
				{termsLink}
				{isLastUsedAuthMethod}
				onSubmit={handleSignIn}
				onOAuth={handleOAuth}
				onPasskey={handlePasskeyLogin}
			/>
		</AuthGate>
	</AuthPanel>
{/if}
