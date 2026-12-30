export const CSP_REPORT_PATH = '/api/csp-report';

/**
 * Derive a Sentry CSP report endpoint from a Sentry DSN.
 *   DSN:      https://<publicKey>@<host>/<projectId>
 *   Endpoint: https://<host>/api/<projectId>/security/?sentry_key=<publicKey>
 * Returns null for an empty or malformed DSN.
 * @param {string | undefined | null} dsn
 * @returns {string | null}
 */
export function deriveSentryReportUri(dsn) {
	if (!dsn) return null;
	try {
		const url = new URL(dsn);
		const publicKey = url.username;
		const projectId = url.pathname.replace(/^\/+/, '');
		if (!publicKey || !projectId) return null;
		return `${url.protocol}//${url.host}/api/${projectId}/security/?sentry_key=${publicKey}`;
	} catch {
		return null;
	}
}
