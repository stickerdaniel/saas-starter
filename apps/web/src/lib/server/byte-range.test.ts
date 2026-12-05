import { describe, expect, it } from 'vitest';
import { byteRangeResponse } from './byte-range';

const file = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const serve = (range: string | null) =>
	byteRangeResponse(file, range, { 'Content-Type': 'video/mp4' });
const body = async (response: Response) => [...new Uint8Array(await response.arrayBuffer())];

describe('byteRangeResponse', () => {
	it('answers the probe media players send with the two requested bytes', async () => {
		const response = serve('bytes=0-1');
		expect(response.status).toBe(206);
		expect(response.headers.get('Content-Range')).toBe('bytes 0-1/10');
		expect(response.headers.get('Content-Type')).toBe('video/mp4');
		expect(await body(response)).toEqual([0, 1]);
	});

	it.each([
		['bytes=8-', 'bytes 8-9/10', [8, 9]],
		['bytes=-3', 'bytes 7-9/10', [7, 8, 9]],
		['bytes=5-99', 'bytes 5-9/10', [5, 6, 7, 8, 9]],
		['Bytes=0-0', 'bytes 0-0/10', [0]]
	])('serves %s as %s', async (range, contentRange, bytes) => {
		const response = serve(range);
		expect(response.status).toBe(206);
		expect(response.headers.get('Content-Range')).toBe(contentRange);
		expect(await body(response)).toEqual(bytes);
	});

	it.each(['bytes=10-', 'bytes=4-2', 'bytes=-0'])('refuses the unsatisfiable %s', (range) => {
		const response = serve(range);
		expect(response.status).toBe(416);
		expect(response.headers.get('Content-Range')).toBe('bytes */10');
	});

	it.each([null, 'bytes=0-1,4-5', 'items=0-1', 'bytes=-'])(
		'serves the whole file for %s and advertises ranges',
		async (range) => {
			const response = serve(range);
			expect(response.status).toBe(200);
			expect(response.headers.get('Accept-Ranges')).toBe('bytes');
			expect(await body(response)).toEqual([...file]);
		}
	);
});
