import { expect, type APIRequestContext } from '@playwright/test';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { resolveConvexUrl } from './convex-url';

const TOUR = 'app-shell' as const;

/** A Convex client acting as the account signed in to `request`. */
export async function tourClient(request: APIRequestContext) {
	const response = await request.get('/api/auth/convex/token');
	expect(response.ok()).toBe(true);
	const { token } = (await response.json()) as { token: string };
	const client = new ConvexHttpClient(resolveConvexUrl()!);
	client.setAuth(token);
	const { _id: expectedUserId } = await client.query(api.users.viewer, {});
	return {
		status: () => client.query(api.tours.status, { tourId: TOUR, expectedUserId }),
		finish: (outcome: 'completed' | 'dismissed') =>
			client.mutation(api.tours.finish, { tourId: TOUR, outcome, expectedUserId })
	};
}

/** Marks the app tour completed for the signed-in account, so its specs never meet it. */
export async function completeAppTour(request: APIRequestContext) {
	const tour = await tourClient(request);
	await tour.finish('completed');
	expect(await tour.status()).toBe('completed');
}
