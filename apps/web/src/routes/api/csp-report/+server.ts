import type { RequestHandler } from './$types';
import { PUBLIC_SENTRY_DSN } from '$app/env/public';
import { forwardCspReport } from '#lib/security/csp-report.js';

export const prerender = false;

export const POST: RequestHandler = ({ request }) =>
	forwardCspReport(request, { dsn: PUBLIC_SENTRY_DSN, fetch });
