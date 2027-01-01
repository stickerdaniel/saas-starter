<script lang="ts">
	import { untrack } from 'svelte';
	import { usePaginatedQuery, useQuery } from 'convex-svelte';
	import { getTranslate } from '@tolgee/svelte';
	import { api } from '@repo/backend/convex/_generated/api.js';
	import * as Alert from '@repo/ui/src/components/ui/alert/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import SupportThreadRow from '@repo/ui/src/components/ui/owned/support-thread-row.svelte';
	import { Avatar, AvatarImage, AvatarFallback } from '@repo/ui/src/components/ui/avatar/index.ts';
	import BotIcon from '@lucide/svelte/icons/bot';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import InfoIcon from '@lucide/svelte/icons/info';
	import Loader2Icon from '@lucide/svelte/icons/loader-2';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import UsersRoundIcon from '@lucide/svelte/icons/users-round';
	import { supportContext } from './support-context.svelte.ts';
	import AvatarHeading from './avatar-heading.svelte';
	import { FadeOnLoad } from '#lib/utils/fade-on-load.svelte.ts';
	import memberFour from '#blocks/team/avatars/member-four.webp';
	import memberTwo from '#blocks/team/avatars/member-two.webp';
	import memberFive from '#blocks/team/avatars/member-five.webp';
	import { motion } from 'motion-sv';
	import { prefersReducedMotion } from 'svelte/motion';
	import { avatarGroupHover } from '#lib/components/motion/avatar-group-hover.svelte.ts';
	import { SvelteSet } from 'svelte/reactivity';
	import { isSupportAiEnabled } from '@repo/product-config/src/config/support.ts';
	import { page } from '$app/state';
	import { markdownPreview } from '#lib/chat/markdown-preview.ts';
	import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
	import SupportUnreadIndicator from './support-unread-indicator.svelte';
	import { hasConversationActivity } from './thread-activity';

	const { t } = getTranslate();

	const support = supportContext.get();
	const { navigation, conversation } = support;

	// Reactive paginated query keeps every conversation reachable as the inbox grows.
	// Skipped until the owner is known: an authenticated visitor carries the same
	// (empty) argument before and after the session resolves, so a subscription
	// opened too early answers "no conversations" for an owner nobody identified
	// yet, and the greeting claims an empty inbox to someone who has threads.
	const threadsQuery = usePaginatedQuery(
		api.support.threads.listThreads,
		() => (conversation.userId ? {} : 'skip'),
		{ initialNumItems: 20 }
	);

	// Returning from a conversation puts focus back on the row that opened it, so a keyboard
	// user keeps their place. The browser shows the focus ring only after keyboard input.
	let overviewElement = $state<HTMLElement | null>(null);
	let returnFocusThreadId: string | null = null;
	$effect(() => {
		if (navigation.currentView !== 'overview' || !overviewElement) return;
		const threadId = returnFocusThreadId;
		returnFocusThreadId = null;
		if (!threadId) return;
		const active = document.activeElement;
		if (active && active !== document.body && active.isConnected && !active.closest('[inert]')) {
			return;
		}
		overviewElement
			.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(threadId)}"]`)
			?.focus({ preventScroll: true });
	});

	// Filter out threads with no messages (e.g., eagerly created but never used threads)
	const threads = $derived(threadsQuery.results.filter(hasConversationActivity));
	const ownerless = $derived(conversation.ownerResolved && !conversation.userId);
	const isLoading = $derived(!conversation.userId ? !ownerless : threadsQuery.isLoading);
	const loadError = $derived(threadsQuery.error);

	// One name per visible state, rather than conditions combined at each place
	// that renders. Read as independent flags, the query's status, its error and
	// the filtered count kept leaving a combination to no branch at all: a
	// failure after the last page was already loaded belongs to no "there is
	// more to fetch" condition, and went unreported.
	//
	// - waiting: the owner or the first page is still being resolved
	// - initial-error: nothing was ever delivered, so the failure is the view
	// - greeting: nothing to show and nothing left to fetch
	// - list: anything is on screen, or another page could still bring some
	const overviewState = $derived.by(() => {
		if (ownerless) return 'greeting';
		if (loadError && threads.length === 0) return 'initial-error';
		if (isLoading && threads.length === 0) return 'waiting';
		if (threads.length === 0 && threadsQuery.status === 'Exhausted') return 'greeting';
		return 'list';
	});

	// The list's footer, in precedence order. A failure comes first because it
	// can arrive in any pagination status, including one that has nothing left
	// to load. An explicit control rather than infinite scroll: the widget's
	// unread signal covers every conversation the owner has, so an older one
	// carrying an unread reply has to stay reachable without depending on
	// scroll position.
	const footerState = $derived.by(() => {
		if (loadError) return 'error';
		if (threadsQuery.status === 'LoadingMore') return 'loading-more';
		if (threadsQuery.status === 'CanLoadMore') return 'can-load-more';
		return 'none';
	});

	// Query admin avatars for the welcome screen
	const adminAvatarsQuery = useQuery(api.support.threads.getAdminAvatars, {});
	const adminsWithPhoto = $derived(
		(adminAvatarsQuery.data ?? []).flatMap(({ image, name }) => (image ? [{ image, name }] : []))
	);

	const isAdminDataLoaded = $derived(!adminAvatarsQuery.isLoading);

	// Placeholder avatars with grayscale filter when no admin has a photo
	const placeholderAvatars = [memberFour, memberTwo, memberFive];
	// With the agent switched off nobody is behind the bot face, so it drops
	// out of the lineup that promises who will answer.
	const showBotIcon = $derived(isSupportAiEnabled() && adminsWithPhoto.length < 3);

	/**
	 * The greeting shows a stack of up to three faces. The bot takes one of them
	 * when it answers, so the admins get two slots then and three otherwise. Only
	 * admins with a photo appear. Grayscale placeholders fill the slots when no
	 * admin has one.
	 */
	const displayAvatars = $derived.by(() => {
		const slotCount = showBotIcon ? 2 : 3;
		// Shuffle admins for randomness
		const shuffledAdmins = [...adminsWithPhoto].sort(() => Math.random() - 0.5);
		const teamMemberAlt = untrack(() => $t('support.avatar.team_member'));

		if (adminsWithPhoto.length === 0) {
			return placeholderAvatars
				.slice(0, slotCount)
				.map((src) => ({ src, alt: teamMemberAlt, isPlaceholder: true }));
		}

		return shuffledAdmins.slice(0, slotCount).map((admin) => ({
			src: admin.image,
			alt: admin.name ?? teamMemberAlt,
			isPlaceholder: false
		}));
	});

	// Track which avatar image URLs have actually finished loading in the DOM.
	// Populated by each <Avatar>'s onLoadingStatusChange below, so the gate
	// reflects the *displayed* image. bits-ui runs its own internal load and
	// keeps the <img> at display:none until it settles; gating on a separate
	// preload let the stack animate in while the rendered image was still hidden
	// (showing a transparent circle). Keyed by URL, so it survives the shuffle.
	let loadedAvatarUrls = new SvelteSet<string>();

	// Get the image URLs we need to load (only after admin data is ready)
	// This ensures we wait for the actual admin images, not placeholders shown before data loads
	const imageUrlsToLoad = $derived.by(() => {
		if (!isAdminDataLoaded) return [];
		return displayAvatars.map((a) => a.src).filter((url): url is string => !!url);
	});

	// All images are ready when every displayed avatar has settled (loaded or errored)
	const allImagesLoaded = $derived(
		imageUrlsToLoad.length > 0 && imageUrlsToLoad.every((url) => loadedAvatarUrls.has(url))
	);

	// Mark an avatar URL as settled once bits-ui finishes its load. Errors still
	// unblock the entrance so one broken image can't stall the whole greeting.
	function markAvatarSettled(url: string | undefined, status: 'loading' | 'loaded' | 'error') {
		if (url && status !== 'loading') loadedAvatarUrls.add(url);
	}

	// Fallback: force the entrance animation if an image takes too long to load.
	// Uses a plain setTimeout (not runed's useDebounce): calling a useDebounce
	// function inside an $effect makes the effect track the debouncer's internal
	// reactive state, so it re-runs, cancels itself in cleanup, reschedules, and
	// loops until `effect_update_depth_exceeded` (the debounced callback never
	// fires, so allImagesLoaded never settles). See #402 regression.
	const ANIMATION_TIMEOUT = 3000;

	$effect(() => {
		if (allImagesLoaded || !isAdminDataLoaded) return;

		const timer = setTimeout(() => {
			imageUrlsToLoad.forEach((url) => loadedAvatarUrls.add(url));
		}, ANIMATION_TIMEOUT);

		return () => clearTimeout(timer);
	});

	// Fade animation state - triggers only on first successful load
	const threadsFade = new FadeOnLoad();

	// Track first load to trigger fade animation (one-time side effect)
	$effect(() => {
		if (!isLoading && !threadsFade.hasLoadedOnce) {
			threadsFade.markLoaded();
		}
	});

	/**
	 * Format a timestamp as relative time (e.g., "a few seconds ago", "3 minutes ago")
	 *
	 * The customer-facing widget intentionally uses bespoke Tolgee phrasing for
	 * relative time, distinct from the admin path (thread-list/thread-details),
	 * which renders date-fns formatDistanceToNow. Keep this hand-rolled wording.
	 */
	function formatRelativeTime(timestamp?: number): string {
		if (!timestamp) return '';

		const now = Date.now();
		const diff = now - timestamp;
		const seconds = Math.floor(diff / 1000);
		const minutes = Math.floor(seconds / 60);
		const hours = Math.floor(minutes / 60);
		const days = Math.floor(hours / 24);

		if (seconds < 10) return $t('support.time.just_now');
		if (seconds < 60) return $t('support.time.few_seconds_ago');
		if (minutes === 1) return $t('support.time.one_minute_ago');
		if (minutes < 60) return $t('support.time.minutes_ago', { minutes });
		if (hours === 1) return $t('support.time.one_hour_ago');
		if (hours < 24) return $t('support.time.hours_ago', { hours });
		if (days === 1) return $t('support.time.yesterday');
		if (days < 7) return $t('support.time.days_ago', { days });

		return new Date(timestamp).toLocaleDateString(page.data.lang ?? DEFAULT_LANGUAGE);
	}
</script>

<div
	bind:this={overviewElement}
	class="flex h-full flex-col"
	inert={navigation.currentView !== 'overview' ? true : undefined}
>
	<!-- Thread List -->
	<div class="min-h-0 flex-1 scroll-py-1 overflow-y-auto">
		<!-- Announced for the same reason as the paging failure below: it arrives
		     after the view is already open, without moving focus, so nothing else
		     would tell a screen reader that the conversations failed to load. The
		     region has to outlive the message; a status container that appears
		     already holding its text is not reliably read out. -->
		<div role="status" class={overviewState === 'initial-error' ? 'h-full' : undefined}>
			{#if overviewState === 'initial-error'}
				<div
					class="flex h-full items-center justify-center p-8 text-center text-balance text-destructive"
					data-testid="support-threads-error"
				>
					{$t('support.thread.load_error')}
				</div>
			{/if}
		</div>
		{#if navigation.linkRefused}
			<div class="p-4 pb-0">
				<Alert.Root>
					<InfoIcon />
					<Alert.Description>{$t('support.thread.other_browser')}</Alert.Description>
				</Alert.Root>
			</div>
		{/if}
		{#if overviewState === 'initial-error'}
			<!-- The message above stands in for the list. -->
		{:else if overviewState === 'greeting'}
			<!-- Empty state with greeting (only shown after query completes) -->
			<div class="flex h-full flex-col justify-start">
				<div class="m-10 flex flex-col items-start">
					<!-- Avatar stack: Conditional bot icon + admin avatars -->
					<!-- Presentation only: the faces say who will answer, they are not a choice
					     the user can make, so the row lifts on hover and carries no cursor,
					     focus ring or click target. -->
					<div class="mb-6 flex -space-x-3" {@attach avatarGroupHover}>
						{#if showBotIcon}
							<!-- Avatar 1: Bot icon (only shown when <3 admins have a photo) -->
							<motion.div
								class="motion-reduce:transform-none!"
								initial={{ opacity: 0, y: prefersReducedMotion.current ? 0 : 20 }}
								animate={allImagesLoaded
									? { opacity: 1, y: 0 }
									: { opacity: 0, y: prefersReducedMotion.current ? 0 : 20 }}
								transition={{
									opacity: { duration: 0.2, delay: 0.1 },
									y: { type: 'spring', stiffness: 260, damping: 12, mass: 0.8, delay: 0.1 }
								}}
							>
								<Avatar size="xl" outline="secondary" surface="primary" motion="stack">
									<AvatarFallback variant="primary">
										<BotIcon class="size-8" />
									</AvatarFallback>
								</Avatar>
							</motion.div>
						{/if}

						<!-- Avatars: Admin avatars or grayscale placeholders -->
						{#each displayAvatars as avatar, i (i)}
							{@const delay = showBotIcon ? 0.15 + i * 0.05 : 0.1 + i * 0.05}
							<motion.div
								class="motion-reduce:transform-none!"
								initial={{ opacity: 0, y: prefersReducedMotion.current ? 0 : 20 }}
								animate={allImagesLoaded
									? { opacity: 1, y: 0 }
									: { opacity: 0, y: prefersReducedMotion.current ? 0 : 20 }}
								transition={{
									opacity: { duration: 0.2, delay },
									y: { type: 'spring', stiffness: 260, damping: 12, mass: 0.8, delay }
								}}
							>
								<Avatar
									size="xl"
									outline="secondary"
									motion="stack"
									onLoadingStatusChange={(status) => markAvatarSettled(avatar.src, status)}
								>
									<AvatarImage
										src={avatar.src}
										alt={avatar.alt}
										appearance={avatar.isPlaceholder ? 'placeholder' : 'default'}
									/>
									<!-- Never transparent while loading: neutral circle for placeholders,
									     the admin's initial otherwise (also the timeout-path safety net). -->
									<AvatarFallback variant={avatar.isPlaceholder ? 'default' : 'primary'}>
										{#if avatar.isPlaceholder}
											<UsersRoundIcon class="size-6" />
										{:else}
											<span class="text-lg font-medium">{avatar.alt.charAt(0).toUpperCase()}</span>
										{/if}
									</AvatarFallback>
								</Avatar>
							</motion.div>
						{/each}
					</div>

					<!-- Greeting (gated on allImagesLoaded so the whole entrance plays as one
					     sequence once the avatars are ready, instead of text-then-avatars) -->
					<motion.h2
						initial={{ opacity: 0, y: prefersReducedMotion.current ? 0 : 6, filter: 'blur(6px)' }}
						animate={allImagesLoaded
							? { opacity: 1, y: 0, filter: 'blur(0px)' }
							: { opacity: 0, y: prefersReducedMotion.current ? 0 : 6, filter: 'blur(6px)' }}
						transition={{ duration: 0.4, delay: 0.25, ease: 'easeOut' }}
						class="mb-4 text-5xl font-semibold text-muted-foreground motion-reduce:transform-none!"
					>
						{$t('support.greeting.hi')} 👋
					</motion.h2>

					<!-- Main heading -->
					<motion.h3
						initial={{ opacity: 0, y: prefersReducedMotion.current ? 0 : 6, filter: 'blur(6px)' }}
						animate={allImagesLoaded
							? { opacity: 1, y: 0, filter: 'blur(0px)' }
							: { opacity: 0, y: prefersReducedMotion.current ? 0 : 6, filter: 'blur(6px)' }}
						transition={{ duration: 0.4, delay: 0.5, ease: 'easeOut' }}
						class="text-3xl font-bold motion-reduce:transform-none!"
					>
						{$t('support.greeting.how_can_we_help')}
					</motion.h3>
				</div>
			</div>
		{:else}
			<!-- Thread list with fade-in animation on first load -->
			<!-- data-tolgee-restricted: thread previews may contain ZWNJ/ZWJ (tolgee/tolgee-js#3475) -->
			<div data-tolgee-restricted class={threadsFade.animationClass}>
				{#each threads as thread (thread._id)}
					{@const showAdminAvatar = thread.isHandedOff && thread.assignedAdmin}
					<SupportThreadRow
						type="button"
						data-thread-id={thread._id}
						onclick={() => {
							returnFocusThreadId = thread._id;
							support.selectThread(
								thread._id,
								thread.lastAgentName,
								thread.isHandedOff,
								thread.assignedAdmin,
								thread.notificationEmail
							);
						}}
					>
						<AvatarHeading
							icon={thread.isHandedOff
								? thread.assignedAdmin?.image || thread.assignedAdmin?.name
									? undefined
									: UsersRoundIcon
								: BotIcon}
							image={showAdminAvatar ? thread.assignedAdmin?.image : undefined}
							title={markdownPreview(thread.lastMessage) ||
								thread.summary ||
								$t('support.thread.new_conversation')}
							subtitle={`${thread.lastMessageRole === 'user' ? $t('support.message.role_you') : showAdminAvatar ? thread.assignedAdmin?.name || $t('support.message.role_support') : thread.lastAgentName || $t('support.message.role_kai')}, ${formatRelativeTime(thread.lastMessageAt)}`}
							bold={false}
							fallbackText={thread.isHandedOff && thread.assignedAdmin?.name
								? thread.assignedAdmin.name
								: undefined}
						/>

						<!-- A conversation carries one unread flag rather than a reply
						     count, so the row indicator stays a bare dot. -->
						<SupportUnreadIndicator inline count={thread.hasUnreadAdminReply ? 1 : 0} />
						{#if thread.hasUnreadAdminReply}
							<span class="sr-only">{$t('support.thread.unread_reply')}</span>
						{/if}

						<ChevronRightIcon class="size-5 shrink-0 text-muted-foreground rtl:-scale-x-100" />
					</SupportThreadRow>
				{/each}

				<!-- The region outlives every message it carries, including the one that
				     follows a list with nothing left to load: a status container that
				     appears already holding its text is not reliably read out, and the
				     failure can arrive from any pagination status. It stays empty, and so
				     invisible, whenever there is nothing to report. -->
				<div role="status">
					{#if footerState === 'error'}
						<p class="p-4 text-center text-sm text-balance text-destructive">
							{$t('support.thread.load_error')}
						</p>
					{/if}
				</div>

				<!-- A failed page leaves the query reporting whichever status it had and
				     the hook exposes no reset, so nothing here can start another attempt:
				     loadMore only acts while the status says more can load. Keeping the
				     control visible would hand the visitor a button that does nothing, so
				     the message above stands in its place; the control returns by itself
				     once the subscription recovers.

				     Replacing the control does drop focus to the document. Moving it onto
				     the message and back was tried and removed: every version had to
				     remember across renders whether it owed focus back, and a recovery
				     that ends the pagination leaves no control to return it to, so the
				     debt outlived the situation and was collected by an unrelated control
				     later. The announcement carries the outcome. -->
				{#if footerState === 'loading-more' || footerState === 'can-load-more'}
					<div class="p-4">
						<Button
							variant="ghost"
							class="w-full"
							disabled={footerState === 'loading-more'}
							onclick={() => threadsQuery.loadMore(20)}
						>
							{#if footerState === 'loading-more'}
								<Loader2Icon
									class="size-4 text-muted-foreground motion-safe:animate-spin"
									aria-hidden="true"
								/>
							{/if}
							{$t('support.button.show_older_conversations')}
						</Button>
					</div>
				{/if}
			</div>
		{/if}
	</div>

	<!-- New Message Button -->
	<div class="shrink-0 border-t border-border/50 bg-secondary p-4">
		<Button
			shape="pill"
			class="w-full"
			onclick={() => support.startNewThread()}
			size="lg"
			disabled={conversation.isRateLimited}
		>
			<PlusIcon />
			{$t('support.button.start_new_conversation')}
		</Button>
	</div>
</div>
