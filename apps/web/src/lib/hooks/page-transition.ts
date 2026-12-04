import type { OnNavigate } from '$app/navigation';

const SLOW_NAVIGATION_MS = 250;

const ignore = () => {};

/**
 * Fade page navigations via the View Transitions API (see layout.css).
 * Same-path navigations (table sort/pagination/search param churn) and
 * reduced motion stay instant. Rendering is frozen on the old snapshot
 * while the transition waits for the navigation, which would hide
 * RouteProgress on slow loads - so slow navigations bail out of the
 * transition and fall back to the progress bar.
 *
 * Skipping a transition rejects `ready`, and a navigation that a newer one
 * aborts rejects all three promises. Both are expected outcomes of a fade,
 * so they are consumed here instead of surfacing as unhandled rejections.
 */
export function fadePageNavigation(navigation: OnNavigate): Promise<void> | undefined {
	if (!document.startViewTransition) return;
	if (navigation.to?.url.pathname === navigation.from?.url.pathname) return;
	if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

	return new Promise((resolve) => {
		let completed = false;
		const transition = document.startViewTransition(async () => {
			resolve();
			await navigation.complete;
			completed = true;
		});
		transition.ready.catch(ignore);
		transition.finished.catch(ignore);
		transition.updateCallbackDone.catch(ignore);
		setTimeout(() => {
			if (!completed) transition.skipTransition();
		}, SLOW_NAVIGATION_MS);
	});
}
