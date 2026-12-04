import { expect, type APIRequestContext } from '@playwright/test';
import { ConvexHttpClient } from 'convex/browser';
import { resolveConvexUrl } from './convex-url';
import { resolveSiteUrl } from './site-url';

export async function sessionUserId(request: APIRequestContext): Promise<string | null> {
	const response = await request.get('/api/auth/get-session');
	expect(response.ok()).toBe(true);
	const session = (await response.json()) as { user?: { id: string } } | null;
	return session?.user?.id ?? null;
}

export async function signInVisitor(request: APIRequestContext) {
	const signIn = await request.post('/api/auth/sign-in/anonymous', {
		data: {},
		headers: { origin: new URL(resolveSiteUrl()).origin }
	});
	expect(signIn.ok()).toBe(true);
	const { user } = (await signIn.json()) as { user: { id: string } };
	const tokenResponse = await request.get('/api/auth/convex/token');
	expect(tokenResponse.ok()).toBe(true);
	const { token } = (await tokenResponse.json()) as { token: string };
	const client = new ConvexHttpClient(resolveConvexUrl()!);
	client.setAuth(token);
	return { userId: user.id, client };
}
