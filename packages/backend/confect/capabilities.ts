import * as Effect from 'effect/Effect';
import { devNotice } from '../shared/dev/notice';
import { githubOAuth, googleOAuth } from './env';

export const availableOAuthProviders = Effect.sync(() => {
	const providers = { google: googleOAuth.enabled, github: githubOAuth.enabled };
	if (!providers.google) {
		devNotice({
			feature: 'Google sign-in',
			missing: ['AUTH_GOOGLE_ID', 'AUTH_GOOGLE_SECRET'],
			scope: 'convex'
		});
	}
	if (!providers.github) {
		devNotice({
			feature: 'GitHub sign-in',
			missing: ['AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET'],
			scope: 'convex'
		});
	}
	return providers;
});
