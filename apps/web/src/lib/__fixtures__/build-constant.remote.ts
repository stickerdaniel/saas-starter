import { query } from '$app/server';

const bundled = __SENTRY_BUNDLED__;

export const sentryBundled = query(async () => bundled);
