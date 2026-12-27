const steps = new Set<() => Promise<void>>();

/** Runs `step` before the next sign-out or impersonation change, until `signal` aborts. */
export function beforeAuthChange(step: () => Promise<void>, signal: AbortSignal): void {
	steps.add(step);
	signal.addEventListener('abort', () => steps.delete(step), { once: true });
}

export async function finishBeforeAuthChange(): Promise<void> {
	await Promise.all([...steps].map((step) => step()));
}
