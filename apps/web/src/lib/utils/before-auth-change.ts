const LONGEST_WAIT_MS = 3000;
const steps = new Set<() => Promise<void>>();

/** Runs `step` before the next sign-out or impersonation change, until `signal` aborts. */
export function beforeAuthChange(step: () => Promise<void>, signal: AbortSignal): void {
	steps.add(step);
	signal.addEventListener('abort', () => steps.delete(step), { once: true });
}

/**
 * Waits for the steps while the page is visible, and for 3 s at most: a closing tab or
 * a request without an answer must not keep the session alive. A failed step ends its wait.
 */
export async function finishBeforeAuthChange(): Promise<void> {
	if (steps.size === 0) return;
	const waitedEnough = new Promise<void>((resolve) => {
		document.addEventListener('visibilitychange', () => resolve(), { once: true });
		setTimeout(resolve, LONGEST_WAIT_MS);
	});
	await Promise.race([Promise.allSettled([...steps].map((step) => step())), waitedEnough]);
}
