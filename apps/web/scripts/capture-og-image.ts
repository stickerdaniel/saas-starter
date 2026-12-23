import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Browser } from '@playwright/test';
import { computeDevPort, parsePortOverride, portlessOwnsPort } from './dev-ports';
import { IMAGE_PATH, stampImageUrl } from './generate-og-image-url';

const ROOT = resolve(import.meta.dirname, '..');
const PREVIEW_PATH = join(ROOT, '../../scratch/og-image-preview.png');
const USAGE =
	"Usage: bun run capture:og-image --route <path or URL> --selector '<element>' [--fit-safe-area] [--dark] [--out <file.png>]";

const CARD = { width: 1200, height: 630 } as const;
const CAPTURE_SCALE = 3;
const MAX_BYTES = 300_000;
const WHOLE_CARD = { left: 40, top: 40, width: 1120, height: 550 } as const;
const SAFE_AREA = { left: 325, top: 40, width: 550, height: 460 } as const;
const THUMBNAIL = 80;
const PREVIEW_STRIP = 120;
const SETTLE_TIMEOUT_MS = 10_000;

const dataUrl = (png: Uint8Array) => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

function isolate(target: Element): string {
	for (const element of document.querySelectorAll<HTMLElement>('body *')) {
		if (element.contains(target) || target.contains(element)) continue;
		if (/fixed|sticky/.test(getComputedStyle(element).position))
			element.style.setProperty('opacity', '0', 'important');
	}
	for (let parent = target.parentElement; parent; parent = parent.parentElement) {
		const { backgroundColor } = getComputedStyle(parent);
		if (backgroundColor !== 'rgba(0, 0, 0, 0)') return backgroundColor;
	}
	return 'white';
}

async function captureElement(browser: Browser, url: string, selector: string, dark: boolean) {
	const page = await browser.newPage({
		viewport: CARD,
		deviceScaleFactor: CAPTURE_SCALE,
		colorScheme: dark ? 'dark' : 'light',
		reducedMotion: 'reduce'
	});
	const response = await page.goto(url, { waitUntil: 'load' }).catch((error: Error) => {
		throw new Error(`Could not open ${url}. Start the app with \`bun run dev\`.\n${error.message}`);
	});
	if (!response?.ok()) throw new Error(`${url} answered ${response?.status()}.`);
	const target = page.locator(selector);
	await target.waitFor({ state: 'visible', timeout: SETTLE_TIMEOUT_MS }).catch((error: Error) => {
		throw new Error(
			`--selector '${selector}' must name exactly one visible element on ${url}.\n${error.message}`
		);
	});
	await target.scrollIntoViewIfNeeded();
	await page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT_MS }).catch(() => {});
	await page.evaluate(() => document.fonts.ready);
	const background = await target.evaluate(isolate);
	return { background, element: await target.screenshot({ animations: 'disabled' }) };
}

async function render(browser: Browser, height: number, body: string): Promise<Buffer> {
	const page = await browser.newPage({ viewport: { width: CARD.width, height } });
	await page.setContent(`<!doctype html><style>*{box-sizing:border-box;margin:0}</style>${body}`);
	return page.screenshot();
}

interface Area {
	left: number;
	top: number;
	width: number;
	height: number;
}

const place = ({ left, top, width, height }: Area) =>
	`position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;

const frame = (browser: Browser, element: Uint8Array, background: string, area: Area) =>
	render(
		browser,
		CARD.height,
		`<body style="background:${background}">
			<img src="${dataUrl(element)}" style="${place(area)};object-fit:scale-down">`
	);

function preview(browser: Browser, card: Uint8Array) {
	const square = {
		left: (CARD.width - CARD.height) / 2,
		top: 0,
		width: CARD.height,
		height: CARD.height
	};
	const outline = 'outline:2px solid white;border:2px dashed';
	return render(
		browser,
		CARD.height + PREVIEW_STRIP,
		`<img src="${dataUrl(card)}" style="display:block">
		<div style="${place(square)};${outline} blue"></div>
		<div style="${place(SAFE_AREA)};${outline} red"></div>
		<div style="display:flex;align-items:center;gap:20px;height:${PREVIEW_STRIP}px;padding:20px;background:lightgray;color:black;font:18px sans-serif">
			<img src="${dataUrl(card)}" style="width:${THUMBNAIL}px;height:${THUMBNAIL}px;object-fit:cover">
			<p>WhatsApp thumbnail at ${THUMBNAIL} px, cut from the blue square.<br>Keep the name inside the red safe area.</p>
		</div>`
	);
}

async function compress(png: Uint8Array): Promise<Buffer> {
	const full = await new Bun.Image(png).png({ compressionLevel: 9 }).buffer();
	if (full.length < MAX_BYTES) return full;
	const indexed = await new Bun.Image(png)
		.png({ compressionLevel: 9, palette: true, dither: true })
		.buffer();
	if (indexed.length < MAX_BYTES) return indexed;
	throw new Error(
		`The image takes ${Math.ceil(indexed.length / 1000)} kB with 256 colors, the limit is ${MAX_BYTES / 1000} kB. Select an element with less photo or texture.`
	);
}

const devOrigin = () =>
	portlessOwnsPort()
		? process.env.PORTLESS_SITE_URL
		: `http://localhost:${parsePortOverride('DEV_VITE_PORT') ?? computeDevPort(ROOT)}`;

async function main() {
	const { values } = parseArgs({
		options: {
			route: { type: 'string' },
			selector: { type: 'string' },
			'fit-safe-area': { type: 'boolean', default: false },
			dark: { type: 'boolean', default: false },
			out: { type: 'string' }
		}
	});
	const { route, selector, dark, out } = values;
	if (!route || !selector) throw new Error(USAGE);
	const url = new URL(route, devOrigin()).href;
	const imagePath = out ? resolve(out) : IMAGE_PATH;
	const previewPath = out ? imagePath.replace(/(\.png)?$/i, '-preview.png') : PREVIEW_PATH;
	const area = values['fit-safe-area'] ? SAFE_AREA : WHOLE_CARD;

	const browser = await chromium.launch();
	try {
		const { element, background } = await captureElement(browser, url, selector, dark);
		const image = await compress(await frame(browser, element, background, area));
		const checked = await preview(browser, image);
		mkdirSync(dirname(previewPath), { recursive: true });
		writeFileSync(previewPath, checked);
		writeFileSync(imagePath, image);
		const { width, height } = await new Bun.Image(image).metadata();
		console.log(`Wrote ${imagePath} (${width}x${height}, ${(image.length / 1000).toFixed(1)} kB)`);
		if (!out) stampImageUrl();
		console.log(`Check that the name is readable: ${previewPath}`);
	} finally {
		await browser.close();
	}
}

if (import.meta.main) {
	await main().catch((error: Error) => {
		console.error(error.message);
		process.exit(1);
	});
}
