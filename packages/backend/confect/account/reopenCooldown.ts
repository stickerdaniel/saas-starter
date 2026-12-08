/**
 * Covers the longest documented Convex runtime action (30 minutes) with
 * margin, and outlasts every reset and verification link issued before the
 * closure (60 minutes).
 */
export const REOPEN_COOLDOWN_MS = 65 * 60 * 1000;

/** The first moment an admin can reopen an account closed at `closedAt`. */
export const reopenAvailableAt = (closedAt: number) => closedAt + REOPEN_COOLDOWN_MS;
