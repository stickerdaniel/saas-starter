<script lang="ts">
	import CommandTrigger from '#lib/components/global-search/command-trigger.svelte';
	import LightSwitch from '@repo/ui/src/components/ui/light-switch/light-switch.svelte';
	import LanguageSwitcher from '#lib/components/LanguageSwitcher.svelte';
	import Button from '@repo/ui/src/components/ui/button/button.svelte';
	import MarketingWordmark from '@repo/ui/src/components/ui/owned/marketing-wordmark.svelte';
	import { cn } from '@repo/ui/src/utils.ts';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Menu from '@lucide/svelte/icons/menu';
	import X from '@lucide/svelte/icons/x';
	import LogOut from '@lucide/svelte/icons/log-out';
	import UserXIcon from '@lucide/svelte/icons/user-x';
	import Logo from '#lib/components/icons/logo.svelte';
	import GithubIcon from '#lib/components/icons/github-icon.svelte';
	import { authClient } from '#lib/auth-client.js';
	import { impersonationContext } from '#lib/hooks/use-impersonation.svelte.ts';
	import { useAuth } from '#lib/auth/account-auth.svelte.ts';
	import { T, getTranslate } from '@tolgee/svelte';
	import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
	import { getRepositoryUrl } from '@repo/product-config/src/config/site.ts';
	import { activeUploadsContext } from '#lib/hooks/active-uploads.svelte.ts';
	import { clearPersistedChatState } from '#lib/chat/core/chat-persisted-state.ts';
	import { shouldShowMarketingAuthControls } from './marketing-auth-controls';
	import { duringAuthChange } from '#lib/analytics/client.js';

	const { t } = getTranslate();

	// Consulted before navigations this component starts on the user's behalf,
	// so an in-flight upload elsewhere on the page cannot stop them.
	const activeUploads = activeUploadsContext.getOr(null);
	const auth = useAuth();
	let signingOut = $state(false);
	const isAuthenticated = $derived(auth.isAuthenticated && !signingOut);

	// The app shell links here from the sidebar logo, so an impersonating admin can
	// reach this header. Signing out from here would end the impersonated session
	// and strand the admin, so the control becomes Stop Impersonating instead.
	const impersonation = impersonationContext.get();

	// Capture once at mount. The server can see the HttpOnly Better Auth session
	// cookie even when the short-lived Convex JWT needs client-side recovery.
	const ssrAuthenticated = auth.isAuthenticated;
	const ssrHasSession = page.data.hasAuthSession ?? false;

	let sessionChecked = $state(false);
	$effect(() => {
		const unsub = authClient.useSession().subscribe((s) => {
			if (!s.isPending) sessionChecked = true;
		});
		return unsub;
	});

	// A surviving session without a JWT waits for the client check, avoiding a
	// Login → Dashboard flash. Signed-out and SSR-authenticated visitors render
	// their controls immediately.
	const showAuthButtons = $derived(
		shouldShowMarketingAuthControls({
			ssrAuthenticated,
			ssrHasSession,
			sessionChecked,
			authLoading: auth.isLoading
		})
	);

	async function signOut() {
		signingOut = true;
		const result = await duringAuthChange(
			(fetchOptions) => authClient.signOut({ fetchOptions }),
			(result) => !result.error
		);
		if (!result.error) {
			clearPersistedChatState();
			// The session is already gone; see nav-user.svelte.
			const home = resolve(localizedHref('/'));
			await (activeUploads?.exempt(home, goto) ?? goto(home));
		} else {
			signingOut = false;
		}
	}

	// Scroll detection for button swap
	let scrollY = $state(0);
	const isAtTop = $derived(scrollY < 10);

	// $derived menu items (href must update on lang switch)
	let menuItems = $derived([
		{ translationKey: 'nav.home', href: localizedHref('/') },
		{ translationKey: 'nav.pricing', href: localizedHref('/pricing') }
	]);

	const withoutTrailingSlash = (path: string) => path.replace(/\/+$/, '');
	const ariaCurrent = (href: string) =>
		withoutTrailingSlash(href) === withoutTrailingSlash(page.url.pathname) ? 'page' : undefined;

	let menuState = $state(false);
	let menu = $state<HTMLElement | null>(null);
	let menuButton = $state<HTMLElement | null>(null);

	function closeMenuFromOutside({ target }: MouseEvent) {
		if (!menuState || !(target instanceof Node)) return;
		if (menu?.contains(target) || menuButton?.contains(target)) return;
		menuState = false;
	}

	function closeMenuOnEscape(event: KeyboardEvent) {
		if (!menuState || event.key !== 'Escape') return;
		menuState = false;
		menuButton?.focus();
	}
</script>

<svelte:window bind:scrollY onclickcapture={closeMenuFromOutside} onkeydown={closeMenuOnEscape} />

<header class="font-marketing-critical">
	<!-- iOS Safari continues the colour of an opaque element at the top edge behind its status and
	     address bars. Without the strip, page text shows beside the clock. 4 px are too few. -->
	<nav
		class="fixed inset-x-0 top-(--top-notices-height,0px) z-40 scroll-lock-inset pt-4 before:absolute before:inset-x-0 before:top-0 before:h-4 before:bg-background lg:before:hidden"
	>
		<div class="mx-auto max-w-6xl px-6 lg:px-12">
			<div
				class="-mx-2 flex w-[calc(100%+1rem)] items-center justify-between rounded-2xl border marketing-shell-panel px-6 py-4 transition-[height,transform,background-color,border-color] duration-300 lg:-mx-8 lg:w-[calc(100%+4rem)] lg:px-8"
			>
				<!-- Logo -->
				<MarketingWordmark href={resolve(localizedHref('/'))}>
					<Logo class="size-5" />
					{LEGAL_CONFIG.brandName}
				</MarketingWordmark>

				<!-- Desktop Navigation -->
				<ul class="hidden gap-2 text-sm lg:flex">
					{#each menuItems as item (item.translationKey)}
						<li>
							<Button
								variant="ghost-muted"
								size="sm"
								href={resolve(item.href)}
								aria-current={ariaCurrent(item.href)}
							>
								<T keyName={item.translationKey} />
							</Button>
						</li>
					{/each}
				</ul>

				<!-- Desktop Actions -->
				<div class="hidden items-center gap-3 lg:flex">
					<CommandTrigger />
					<Button
						variant="ghost"
						size="icon-sm"
						href={getRepositoryUrl()}
						target="_blank"
						rel="noopener noreferrer"
						aria-label={$t('aria.github_repository')}
					>
						<GithubIcon />
					</Button>
					<LightSwitch variant="ghost" />
					<LanguageSwitcher variant="ghost" />
					<div class="relative flex items-center">
						<!-- Spacer: always reserves width of widest button combo -->
						<div class="pointer-events-none invisible flex items-center gap-3" aria-hidden="true">
							<Button variant="ghost" size="sm" tabindex={-1}>
								<T keyName="nav.login" />
							</Button>
							<Button size="sm" tabindex={-1}>
								<T keyName="nav.signup" />
							</Button>
						</div>
						{#if showAuthButtons}
							<div
								class={cn(
									'absolute inset-y-0 right-0 flex items-center gap-3',
									!ssrAuthenticated && ssrHasSession && 'motion-safe:animate-fade-in'
								)}
							>
								{#if isAuthenticated}
									<Button
										size="sm"
										href={localizedHref('/app')}
										data-testid="marketing-nav-dashboard"
									>
										<T keyName="nav.dashboard" />
									</Button>
									{#if impersonation.isImpersonating}
										<Button
											variant="outline-warning"
											size="icon-sm"
											onclick={() => impersonation.stop($t)}
											aria-label={$t('app.user_menu.stop_impersonating')}
											data-testid="marketing-nav-stop-impersonating"
										>
											<UserXIcon class="size-4" />
										</Button>
									{:else if impersonation.canSignOut}
										<Button
											variant="outline"
											size="icon-sm"
											onclick={() => signOut()}
											aria-label={$t('aria.logout')}
											data-testid="marketing-nav-logout"
										>
											<LogOut class="size-4" />
										</Button>
									{/if}
								{:else if isAtTop}
									<Button variant="ghost" size="sm" href={localizedHref('/signin')}>
										<T keyName="nav.login" />
									</Button>
									<Button size="sm" href={localizedHref('/signup')}>
										<T keyName="nav.signup" />
									</Button>
								{:else}
									<Button size="sm" href={localizedHref('/signup')}>
										<T keyName="nav.get_started" />
									</Button>
								{/if}
							</div>
						{/if}
					</div>
				</div>

				<!-- Mobile Menu Button -->
				<div class="flex items-center gap-1 lg:hidden">
					<Button
						variant="ghost"
						size="icon-sm"
						href={getRepositoryUrl()}
						target="_blank"
						rel="noopener noreferrer"
						aria-label={$t('aria.github_repository')}
					>
						<GithubIcon />
					</Button>
					<LightSwitch variant="ghost" />
					<LanguageSwitcher variant="ghost" />
					<Button
						bind:ref={menuButton}
						variant="ghost"
						size="icon"
						type="button"
						onclick={() => (menuState = !menuState)}
						aria-label={menuState ? $t('aria.menu_close') : $t('aria.menu_open')}
						aria-expanded={menuState}
						aria-controls="marketing-mobile-menu"
						class="relative z-20"
					>
						<Menu
							class={cn(
								'm-auto size-6 duration-200 motion-reduce:transition-non-spatial',
								menuState && 'scale-0 rotate-180 opacity-0'
							)}
						/>
						<X
							class={cn(
								'absolute inset-0 m-auto size-6 scale-0 -rotate-180 opacity-0 duration-200 motion-reduce:transition-non-spatial',
								menuState && 'scale-100 rotate-0 opacity-100'
							)}
						/>
					</Button>
				</div>
			</div>
		</div>
	</nav>

	<!-- Mobile Menu Dropdown -->
	{#if menuState}
		<div
			bind:this={menu}
			id="marketing-mobile-menu"
			class="fixed top-(--top-notices-height,0px) right-4 left-4 z-30 mt-24 scroll-lock-inset rounded-2xl border border-white/[0.06] bg-background/95 p-6 backdrop-blur-xl lg:hidden"
		>
			<ul class="space-y-1 text-base">
				{#each menuItems as item (item.translationKey)}
					<li>
						<Button
							variant="ghost-muted"
							justify="start"
							href={resolve(item.href)}
							aria-current={ariaCurrent(item.href)}
							class="w-full"
							onclick={() => (menuState = false)}
						>
							<T keyName={item.translationKey} />
						</Button>
					</li>
				{/each}
			</ul>
			<div class="mt-6 flex flex-col gap-3">
				{#if showAuthButtons}
					<div
						class={cn(
							'flex flex-col gap-3',
							!ssrAuthenticated && ssrHasSession && 'motion-safe:animate-fade-in'
						)}
					>
						{#if isAuthenticated}
							<Button
								size="sm"
								href={localizedHref('/app')}
								class="w-full"
								data-testid="marketing-nav-dashboard-mobile"
							>
								<T keyName="nav.dashboard" />
							</Button>
						{:else if isAtTop}
							<Button variant="ghost" size="sm" href={localizedHref('/signin')} class="w-full">
								<T keyName="nav.login" />
							</Button>
							<Button size="sm" href={localizedHref('/signup')} class="w-full">
								<T keyName="nav.signup" />
							</Button>
						{:else}
							<Button size="sm" href={localizedHref('/signup')} class="w-full">
								<T keyName="nav.get_started" />
							</Button>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</header>
