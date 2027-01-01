const NOTIFICATION_COOLDOWN_MS = 30 * 60 * 1000;

/** How long the next mail about admin replies has to wait for the last one. */
export function notificationDelay(notificationSentAt: number | undefined): number {
	if (!notificationSentAt) return 0;
	return Math.max(0, notificationSentAt + NOTIFICATION_COOLDOWN_MS - Date.now());
}
