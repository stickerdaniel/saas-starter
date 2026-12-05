import { read } from '$app/server';
import video from '#lib/assets/og-video.mp4';
import { byteRangeResponse } from '#lib/server/byte-range.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request }) =>
	byteRangeResponse(new Uint8Array(await read(video).arrayBuffer()), request.headers.get('range'), {
		'Content-Type': 'video/mp4',
		'Cache-Control': 'public, max-age=86400'
	});
