import { read } from '$app/server';
import video from '#lib/assets/og-video.mp4';
import { byteRangeResponse } from '#lib/server/byte-range.js';
import type { RequestHandler } from './$types';

// SvelteKit answers HEAD with this handler; RFC 9110 has HEAD ignore Range.
export const GET: RequestHandler = async ({ request }) =>
	byteRangeResponse(
		new Uint8Array(await read(video).arrayBuffer()),
		request.method === 'GET' ? request.headers.get('range') : null,
		{
			'Content-Type': 'video/mp4',
			'Cache-Control': 'public, max-age=86400'
		}
	);
