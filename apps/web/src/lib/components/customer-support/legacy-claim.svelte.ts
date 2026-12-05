import { isAnonymousUser } from '@repo/backend/confect/utils/anonymousUser.ts';
import { supportUserId } from './support-user-id.svelte.ts';

let failedClaim = $state<string | null | undefined>(null);

/** Whether this page still waits for the claim of a stored legacy id. */
export const awaitsLegacyClaim = (): boolean =>
	isAnonymousUser(supportUserId.current) && supportUserId.current !== failedClaim;

/** Ends the wait for this page and keeps the id for a claim on the next page. */
export function endFailedLegacyClaim(): void {
	failedClaim = supportUserId.current;
}
