import { reportedLocation } from '#lib/diagnostics/sentry-projection.js';
import { deriveSentryReportUri } from './csp-report-uri.js';

const MAX_REPORT_BYTES = 16 * 1024;
const FORWARD_TIMEOUT_MS = 5_000;
const KEYWORD = /^[a-z-]{1,32}$/;

function keyword(value: unknown): string | undefined {
	return typeof value === 'string' && KEYWORD.test(value) ? value : undefined;
}

function source(value: unknown): string | undefined {
	return typeof value === 'string' ? (reportedLocation(value) ?? keyword(value)) : undefined;
}

function projectReport(body: string, origin: string) {
	let report: unknown;
	try {
		report = Reflect.get(JSON.parse(body), 'csp-report');
	} catch {
		return undefined;
	}
	if (typeof report !== 'object' || report === null) return undefined;
	const field = (name: string): unknown => Reflect.get(report, name);
	if (source(field('document-uri')) !== origin) return undefined;
	const directive = keyword(field('effective-directive')) ?? keyword(field('violated-directive'));
	if (!directive) return undefined;
	return {
		'csp-report': {
			'document-uri': origin,
			'effective-directive': directive,
			'violated-directive': directive,
			'blocked-uri': source(field('blocked-uri')),
			'source-file': source(field('source-file')),
			disposition: keyword(field('disposition'))
		}
	};
}

export async function forwardCspReport(
	request: Request,
	{ dsn, fetch }: { dsn: string | undefined; fetch: typeof globalThis.fetch }
): Promise<Response> {
	const reportUri = deriveSentryReportUri(dsn);
	if (!reportUri) return new Response(null, { status: 404 });
	const length = Number(request.headers.get('content-length') ?? Number.NaN);
	if (!(length <= MAX_REPORT_BYTES)) return new Response(null, { status: 413 });
	const report = projectReport(await request.text(), new URL(request.url).origin);
	if (!report) return new Response(null, { status: 400 });
	await fetch(reportUri, {
		method: 'POST',
		headers: {
			'content-type': 'application/csp-report',
			'user-agent': request.headers.get('user-agent') ?? ''
		},
		body: JSON.stringify(report),
		signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS)
	})
		.then((response) => response.body?.cancel())
		.catch(() => undefined);
	return new Response(null, { status: 204 });
}
