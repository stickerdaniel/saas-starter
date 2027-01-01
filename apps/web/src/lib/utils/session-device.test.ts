import { describe, expect, it } from 'vitest';
import { sessionDevice } from './session-device';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const WEBKIT = 'AppleWebKit/537.36 (KHTML, like Gecko)';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15';

describe('sessionDevice', () => {
	it.each([
		[`${MAC} ${WEBKIT} Chrome/143.0.0.0 Safari/537.36`, 'Chrome', 'macOS', 'laptop'],
		[`${MAC} AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15`, 'Safari', 'macOS', 'laptop'],
		[
			`${WINDOWS} ${WEBKIT} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`,
			'Edge',
			'Windows',
			'desktop'
		],
		[
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
			'Firefox',
			'Windows',
			'desktop'
		],
		[`${IPHONE} Version/26.1 Mobile/15E148 Safari/604.1`, 'Safari', 'iPhone', 'phone'],
		[`${IPHONE} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 'Chrome', 'iPhone', 'phone'],
		[`${IPHONE} Mobile/15E148`, undefined, 'iPhone', 'phone'],
		[
			`Mozilla/5.0 (Linux; Android 10; K) ${WEBKIT} Chrome/143.0.0.0 Mobile Safari/537.36`,
			'Chrome',
			'Android',
			'phone'
		],
		[null, undefined, undefined, 'desktop']
	])('reads %s', (userAgent, browser, system, kind) => {
		expect(sessionDevice(userAgent)).toEqual({ browser, system, kind });
	});
});
