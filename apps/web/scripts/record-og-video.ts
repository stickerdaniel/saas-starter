/**
 * Record the link preview of the landing page: the video src/lib/assets/og-video.mp4,
 * which the /og-video.mp4 route serves with byte ranges, and its poster, static/og-image.png.
 *
 * The script loads the running app's landing page in dark mode at 1200x630 and lays
 * the hero's headline and desk computer out as a close-up card. It takes over the page
 * clock and steps it one frame at a time, so the recording is the real component,
 * free of dropped frames. Two recordings can differ in tour length by a few frames,
 * which changes the video hash and nothing else. It keeps one full tour of the
 * figure, from one power-on to the next, which makes the clip loop without a seam.
 * It encodes H.264 with ffmpeg and stamps the content hashes into the generated URL
 * modules, because link-preview caches key on the URL. og-video.generated.ts also
 * records a hash of the preview's sources; scripts/og-video.test.ts fails once the
 * hero or the figure changes without a new recording.
 *
 * Requires ffmpeg with libx264 on PATH and Playwright's Chromium
 * (`bunx playwright install chromium`). Record against `bun run dev` of this
 * checkout. The output is committed.
 *
 * Usage: bun run record:og-video <landing page URL>
 *   e.g. the /en page that `bun run dev` prints
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { hashImage, renderModule as renderImageModule } from './generate-og-image-url';

const ROOT = resolve(import.meta.dirname, '..');
const VIDEO_PATH = join(ROOT, 'src/lib/assets/og-video.mp4');
const MODULE_PATH = join(ROOT, 'src/lib/components/og-video.generated.ts');
const IMAGE_PATH = join(ROOT, 'static/og-image.png');
const IMAGE_MODULE_PATH = join(ROOT, 'src/lib/components/og-image-url.generated.ts');
const MESSAGES_PATH = join(ROOT, '../../packages/product-config/src/i18n/en.json');
const FIGURE_DIR = join(ROOT, 'src/lib/components/desk-computer');
const FIGURE_SVG = join(FIGURE_DIR, 'desk-computer.svg');
const TOKENS_PATH = join(ROOT, '../../packages/ui/src/components/ui/tokens.css');
// Everything that changes what the card shows: the figure, the headline font and this
// recorder's layout. hero.tagline and the theme's custom properties join them in
// hashPreviewSources.
const PREVIEW_SOURCES = [
	join(FIGURE_DIR, 'DeskComputer.svelte'),
	FIGURE_SVG,
	join(FIGURE_DIR, 'desk-computer.ts'),
	join(ROOT, 'scripts/marketing-fonts.ts'),
	import.meta.filename
];

export const OG_VIDEO_SIZE = { width: 1200, height: 630 } as const;
const FPS = 30;
// Starts the clip once the screen has lit up again, so its first frame shows the prompt.
const START_AFTER_POWER_ON_MS = 600;
const MAX_TOUR_MS = 60_000;
// The poster shows the first command fully typed, shortly after its last key.
const POSTER_AFTER_MS = 400;

export const hashVideo = (bytes: Buffer): string =>
	createHash('sha256').update(bytes).digest('hex').slice(0, 8);

// The rendered headline collapses spaces the way CSS does and keeps its line breaks.
const visibleText = (text: string) =>
	text
		.replace(/[ \t]+/g, ' ')
		.replace(/ ?\n ?/g, '\n')
		.trim();

const heroTagline = (): string =>
	(JSON.parse(readFileSync(MESSAGES_PATH, 'utf8')) as { hero: { tagline: string } }).hero.tagline;

/** Hash of everything the preview shows: the hero headline, the figure, theme, font and layout. */
export function hashPreviewSources(): string {
	const hash = createHash('sha256').update(heroTagline());
	for (const [property] of readFileSync(TOKENS_PATH, 'utf8').matchAll(/--[\w-]+:[^;{}]+;/g))
		hash.update(property);
	for (const file of PREVIEW_SOURCES) hash.update(readFileSync(file));
	return hash.digest('hex').slice(0, 8);
}

export const renderModule = (
	hash: string,
	sources: string
): string => `// GENERATED FILE — do not edit manually.
// Run \`bun run record:og-video <landing page URL>\` to record src/lib/assets/og-video.mp4 again.
// Source: scripts/record-og-video.ts

import type { OgVideo } from './og-video';

// The query string is the video's content hash. Link previews cache the video
// under its URL, so an unchanged URL keeps serving the old clip.
export const OG_VIDEO = {
	url: '/og-video.mp4?v=${hash}',
	type: 'video/mp4',
	width: ${OG_VIDEO_SIZE.width},
	height: ${OG_VIDEO_SIZE.height}
} as const satisfies OgVideo;

// Hash of the hero headline, desk computer, theme, font and recording layout this clip shows.
export const OG_PREVIEW_SOURCES = '${sources}';
`;

// The figure draws its typing rhythm from Math.random. Seeding it where the recorded
// tour starts makes every recording type at the same pace.
function seedRandom() {
	let state = 0x2f6b_9a1d;
	Math.random = () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// Lays the hero's headline and desk computer out as a close-up card on top of the page.
function composeCard() {
	const headline = document.querySelector('h1');
	const figure = document.querySelector<HTMLElement>('.desk-computer');
	if (!headline || !figure) throw new Error('The landing page has no h1 or desk computer.');
	const stage = document.createElement('div');
	stage.style.cssText =
		'position:fixed;inset:0;z-index:2147483647;overflow:hidden;background:var(--background)';
	const title = document.createElement('div');
	const { fontFamily, fontWeight } = getComputedStyle(headline);
	title.textContent = headline.innerText;
	title.style.cssText = `position:absolute;left:150px;top:96px;max-width:360px;white-space:pre-line;font:${fontWeight} 40px/1.08 ${fontFamily};letter-spacing:-0.02em;color:var(--foreground)`;
	figure.style.cssText =
		'position:absolute;width:1500px;left:-60px;top:-330px;margin:0;transform:none;translate:none';
	stage.append(figure, title);
	document.body.append(stage);
	return headline.innerText;
}

// The server-rendered figure, before its animation touches it, matches the local SVG
// only when the server runs this code.
function servesFigure(svg: string) {
	const local = document.createElement('div');
	local.innerHTML = svg;
	const served = document.querySelector('.desk-computer svg');
	return !!served && !!local.firstElementChild?.isEqualNode(served);
}

// CSS animations and transitions run on the compositor's clock, not the page's fake one,
// so each frame pauses them and seeks them to the fake clock.
function seekAnimations(frameMs: number) {
	const now = performance.now();
	const starts = ((window as { __ogVideoStarts?: WeakMap<Animation, number> }).__ogVideoStarts ??=
		new WeakMap());
	for (const animation of document.getAnimations()) {
		let start = starts.get(animation);
		if (start === undefined) {
			start = now - Math.min(Number(animation.currentTime ?? 0), frameMs);
			starts.set(animation, start);
			animation.pause();
		}
		animation.currentTime = now - start;
	}
}

const poweredOn = (page: Page) =>
	page.locator('.desk-computer [data-rocker="on"]').evaluate((rocker) => {
		return (rocker as SVGElement).style.display !== 'none';
	});

const settle = () => new Promise((done) => setTimeout(done, 20));

async function waitForTour(page: Page) {
	for (let attempt = 0; attempt < 200; attempt++) {
		await page.clock.runFor(50);
		await settle();
		const touring = await page
			.locator('.desk-computer [data-part="cursor"]')
			.evaluate((cursor) => cursor.hasAttribute('data-blink'));
		if (touring) return;
	}
	throw new Error('The desk computer did not start its tour. Is the URL the landing page?');
}

async function record(url: string, framesDir: string): Promise<{ frames: number; poster: Buffer }> {
	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({
			viewport: OG_VIDEO_SIZE,
			deviceScaleFactor: 1,
			colorScheme: 'dark',
			reducedMotion: 'no-preference'
		});
		// A running fake clock keeps ticking in real time between runFor calls, so slow
		// screenshots would skip parts of the tour.
		await context.clock.install({ time: 0 });
		await context.clock.pauseAt(1);
		const page = await context.newPage();
		await page.goto(url, { waitUntil: 'load' });
		await page.evaluate(() => document.fonts.ready);
		const stale = 'Record a server that runs this checkout.';
		if (!(await page.evaluate(servesFigure, readFileSync(FIGURE_SVG, 'utf8')))) {
			throw new Error(`The page serves another desk computer than desk-computer.svg. ${stale}`);
		}
		await waitForTour(page);
		const headline = await page.evaluate(composeCard);
		if (visibleText(headline) !== visibleText(heroTagline())) {
			throw new Error(`The page shows "${headline}", not hero.tagline. ${stale}`);
		}

		const frameMs = 1000 / FPS;
		let elapsed = 0;
		let clock = 0;
		const step = async () => {
			elapsed += frameMs;
			const next = Math.round(elapsed);
			await page.clock.runFor(next - clock);
			clock = next;
			if (elapsed > MAX_TOUR_MS * 3) throw new Error('The desk computer tour did not loop.');
		};
		const nextPowerOn = async () => {
			while (await poweredOn(page)) await step();
			while (!(await poweredOn(page))) await step();
		};

		await nextPowerOn();
		await page.evaluate(seedRandom);
		const frames: Buffer[] = [];
		const lines: string[] = [];
		let sawPowerOff = false;
		for (;;) {
			await page.evaluate(seekAnimations, frameMs);
			frames.push(await page.screenshot({ type: 'png' }));
			lines.push((await page.locator('.desk-computer text').textContent()) ?? '');
			await step();
			const on = await poweredOn(page);
			if (!on) sawPowerOff = true;
			else if (sawPowerOff) break;
		}

		const offset = Math.round(START_AFTER_POWER_ON_MS / frameMs);
		const ordered = [...frames.slice(offset), ...frames.slice(0, offset)];
		ordered.forEach((frame, index) =>
			writeFileSync(join(framesDir, `${String(index).padStart(5, '0')}.png`), frame)
		);
		return { frames: ordered.length, poster: frames[posterFrame(lines, frameMs)]! };
	} finally {
		await browser.close();
	}
}

// The first command is complete in the frame before its first erased character.
function posterFrame(lines: readonly string[], frameMs: number): number {
	const erased = lines.findIndex(
		(line, index) => index > 0 && line.length < lines[index - 1]!.length
	);
	if (erased < 0) throw new Error('The tour never erased its first command.');
	const typed = lines.indexOf(lines[erased - 1]!);
	return Math.min(typed + Math.round(POSTER_AFTER_MS / frameMs), erased - 1);
}

function encode(framesDir: string) {
	const result = Bun.spawnSync(
		[
			'ffmpeg',
			'-y',
			'-loglevel',
			'error',
			'-framerate',
			String(FPS),
			'-i',
			join(framesDir, '%05d.png'),
			'-c:v',
			'libx264',
			'-profile:v',
			'high',
			'-preset',
			'veryslow',
			'-crf',
			'26',
			'-pix_fmt',
			'yuv420p',
			'-an',
			'-movflags',
			'+faststart',
			VIDEO_PATH
		],
		{ stdout: 'inherit', stderr: 'inherit' }
	);
	if (!result.success) throw new Error('ffmpeg failed; install ffmpeg with libx264.');
}

if (import.meta.main) {
	const url = process.argv[2];
	if (!url) throw new Error('Usage: bun run record:og-video <landing page URL>');
	const framesDir = mkdtempSync(join(tmpdir(), 'og-video-'));
	try {
		const { frames, poster } = await record(url, framesDir);
		encode(framesDir);
		const hash = hashVideo(readFileSync(VIDEO_PATH));
		writeFileSync(MODULE_PATH, renderModule(hash, hashPreviewSources()));
		writeFileSync(IMAGE_PATH, poster);
		writeFileSync(IMAGE_MODULE_PATH, renderImageModule(hashImage(poster)));
		console.log(
			`Wrote src/lib/assets/og-video.mp4 (${frames} frames at ${FPS} fps), /og-video.mp4?v=${hash}, and static/og-image.png`
		);
	} finally {
		rmSync(framesDir, { recursive: true, force: true });
	}
}
