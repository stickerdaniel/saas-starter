import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { expireCookie } from 'better-auth/cookies';
import type { anonymous } from 'better-auth/plugins/anonymous';

type VisitorPlugin = Pick<ReturnType<typeof anonymous>, 'hooks'>;

const withoutCookie = (header: string, name: string) =>
	header
		.split(/; ?/)
		.filter((pair) => !pair.startsWith(`${name}=`))
		.join('; ');

/**
 * Hides the cookie of an ended session from every sign-in that the visitor
 * plugin follows. The plugin looks for a visitor behind the old cookie after
 * the sign-in, and Better Auth answers a cookie without a session by ending
 * the session cookie of the response, which is the new one by then.
 */
export const endedSession = (visitors: VisitorPlugin) =>
	({
		id: 'ended-session',
		hooks: {
			before: [
				{
					matcher: (ctx) => visitors.hooks.after.some(({ matcher }) => matcher(ctx)),
					handler: createAuthMiddleware(async (ctx) => {
						const { authCookies, internalAdapter, secret } = ctx.context;
						const token = await ctx.getSignedCookie(authCookies.sessionToken.name, secret);
						if (!token) return;
						const previous = await internalAdapter.findSession(token);
						if (previous && new Date(previous.session.expiresAt).getTime() > Date.now()) return;
						if (previous) await internalAdapter.deleteSession(token);
						const headers = new Headers(ctx.headers);
						const { sessionToken, dontRememberToken } = authCookies;
						const cookies = [sessionToken, dontRememberToken].reduce(
							(header, { name }) => withoutCookie(header, name),
							headers.get('cookie') ?? ''
						);
						headers.set('cookie', cookies);
						expireCookie(ctx, dontRememberToken);
						return { context: { headers } };
					})
				}
			]
		}
	}) satisfies BetterAuthPlugin;
