const RAY_ID = /^[0-9a-f]{16}(?:-[A-Z]{3})?$/;
const TITLE_LIMIT = 120;
const BODY_WAIT_MS = 1_000;

const match = (body: string, pattern: RegExp) => pattern.exec(body)?.[1]?.trim();

async function readBody(response: Response): Promise<string> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<string>((resolve) => {
		timer = setTimeout(() => resolve(''), BODY_WAIT_MS);
	});
	try {
		return await Promise.race([response.text().catch(() => ''), late]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Names a failed response in one log line. A 5xx answer adds the Cloudflare
 * error code from the HTML page or the plain `error code: N` body, the page
 * title and the Ray ID, with `-` for each one the response lacks. The title
 * keeps only letters, digits and `.,|:()'_-` so it cannot form a GitHub
 * workflow command, and a body that takes longer than one second counts as empty.
 */
export async function httpFailure(response: Response): Promise<string> {
	const status = `HTTP ${response.status}`;
	if (response.status < 500) return status;
	const body = await readBody(response);
	const code =
		match(body, /<span class="cf-error-code">(\d{3,4})<\/span>/) ??
		match(body, /^error code: (\d{3,4})\s*$/);
	const title = match(body, /<title>([^<]*)<\/title>/i)
		?.replace(/[^\w .,|:()'-]/g, '?')
		.slice(0, TITLE_LIMIT);
	const rayId = [
		response.headers.get('cf-ray'),
		match(body, /Ray ID: <strong[^>]*>([^<]+)<\/strong>/)
	].find((value) => value && RAY_ID.test(value));
	return `${status} cloudflare-error=${code ?? '-'} title=${title ? `"${title}"` : '-'} cf-ray=${rayId ?? '-'}`;
}
