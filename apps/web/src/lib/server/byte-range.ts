/**
 * Answers a GET for a whole file, honouring one `Range: bytes=` interval.
 *
 * Media players such as Apple's AVFoundation probe a video with `Range: bytes=0-1`
 * and drop it when the server answers 200, so a link-preview video has to be served
 * through this rather than as a static asset where the host ignores Range.
 * Multiple intervals or malformed headers get the whole file, as RFC 9110 allows.
 */
export function byteRangeResponse(
	bytes: Uint8Array<ArrayBuffer>,
	range: string | null,
	headers: Record<string, string>
): Response {
	const size = bytes.byteLength;
	const base = { ...headers, 'Accept-Ranges': 'bytes' };
	const match = range?.trim().match(/^bytes=(\d*)-(\d*)$/i);
	if (!match || (match[1] === '' && match[2] === '')) {
		return new Response(bytes, { headers: base });
	}

	const [, first, last] = match;
	const start = first === '' ? Math.max(0, size - Number(last)) : Number(first);
	const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
	if (start > end || start >= size) {
		return new Response(null, {
			status: 416,
			headers: { ...base, 'Content-Range': `bytes */${size}` }
		});
	}
	return new Response(bytes.slice(start, end + 1), {
		status: 206,
		headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${size}` }
	});
}
