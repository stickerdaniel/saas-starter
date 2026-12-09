const RAY_ID = /^[0-9a-f]{16}(?:-[A-Z]{3})?$/;
const TITLE_LIMIT = 120;

const match = (body: string, pattern: RegExp) => pattern.exec(body)?.[1]?.trim();

/**
 * Names a failed response in one log line. A 5xx answer adds the Cloudflare
 * error code from the HTML page or the plain `error code: N` body, the page
 * title and the Ray ID, with `-` for each one the response lacks.
 */
export async function httpFailure(response: Response): Promise<string> {
	const status = `HTTP ${response.status}`;
	if (response.status < 500) return status;
	const body = await response.text().catch(() => '');
	const code =
		match(body, /<span class="cf-error-code">(\d{3,4})<\/span>/) ??
		match(body, /^error code: (\d{3,4})\s*$/);
	const title = match(body, /<title>([^<]*)<\/title>/i)
		?.replace(/[^\x20-\x7e]/g, '?')
		.slice(0, TITLE_LIMIT);
	const rayId = [
		response.headers.get('cf-ray'),
		match(body, /Ray ID: <strong[^>]*>([^<]+)<\/strong>/)
	].find((value) => value && RAY_ID.test(value));
	return `${status} cloudflare-error=${code ?? '-'} title=${title ? JSON.stringify(title) : '-'} cf-ray=${rayId ?? '-'}`;
}
