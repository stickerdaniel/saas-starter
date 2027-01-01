type DeviceKind = 'phone' | 'laptop' | 'desktop';

const BROWSERS: ReadonlyArray<[RegExp, string]> = [
	[/Edg(?:e|A|iOS)?\//, 'Edge'],
	[/OPR\/|OPT\//, 'Opera'],
	[/SamsungBrowser\//, 'Samsung Internet'],
	[/Firefox\/|FxiOS\//, 'Firefox'],
	[/Chrome\/|CriOS\//, 'Chrome'],
	[/Version\/.*Safari\//, 'Safari']
];

const SYSTEMS: ReadonlyArray<[RegExp, string, DeviceKind]> = [
	[/iPhone|iPod/, 'iPhone', 'phone'],
	[/iPad/, 'iPad', 'phone'],
	[/Android/, 'Android', 'phone'],
	[/CrOS/, 'ChromeOS', 'laptop'],
	[/Macintosh/, 'macOS', 'laptop'],
	[/Windows/, 'Windows', 'desktop'],
	[/Linux/, 'Linux', 'desktop']
];

/**
 * The browser and system a session started in. Every browser also names the ones it descends
 * from, and Android names Linux, so the first match counts. Safari on an iPad names a Mac.
 */
export function sessionDevice(userAgent: string | null) {
	const agent = userAgent ?? '';
	const system = SYSTEMS.find(([pattern]) => pattern.test(agent));
	return {
		browser: BROWSERS.find(([pattern]) => pattern.test(agent))?.[1],
		system: system?.[1],
		kind: system?.[2] ?? ('desktop' as const)
	};
}
