/**
 * False only in a production build without `PUBLIC_SENTRY_DSN`, where
 * `vite.config.ts` replaces it with a literal so the bundler drops the SDK import.
 */
declare const __SENTRY_BUNDLED__: boolean;
