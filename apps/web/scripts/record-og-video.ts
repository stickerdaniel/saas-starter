/**
 * Record the hero's desk computer as the link-preview video, src/lib/assets/og-video.mp4,
 * which the /og-video.mp4 route serves with byte ranges.
 *
 * The script loads the running app's landing page in dark mode at 1200x630, takes
 * over the page clock and steps it one frame at a time, so the recording is the
 * real component, free of dropped frames and the same on every machine. It keeps
 * one full tour of the figure, from one power-on to the next, which makes the
 * clip loop without a seam. It then encodes H.264 with ffmpeg and stamps the
 * file's content hash into og-video.generated.ts, because link-preview caches key
 * on the video URL.
 *
 * Requires ffmpeg with libx264 on PATH and Playwright's Chromium
 * (`bunx playwright install chromium`). The output is committed.
 *
 * Usage: bun run record:og-video <landing page URL>
 *   e.g. bun run record:og-video http://localhost:5173/en
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from '@playwright/test';

const ROOT = resolve(import.meta.dirname, '..');
const VIDEO_PATH = join(ROOT, 'src/lib/assets/og-video.mp4');
const MODULE_PATH = join(ROOT, 'src/lib/components/og-video.generated.ts');

export const OG_VIDEO_SIZE = { width: 1200, height: 630 } as const;
const FPS = 30;
// Starts the clip once the screen has lit up again, so its first frame shows the prompt.
const START_AFTER_POWER_ON_MS = 600;
const MAX_TOUR_MS = 60_000;
// Taller than the clip, so the hero lays out as on a desktop screen and the clip can centre it.
const VIEWPORT_HEIGHT = 900;

export const hashVideo = (bytes: Buffer): string =>
	createHash('sha256').update(bytes).digest('hex').slice(0, 8);

export const renderModule = (hash: string): string => `// GENERATED FILE — do not edit manually.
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

// Overlays such as the navigation, consent banner and chat bar are page chrome, not hero.
function hideOverlays() {
	for (const element of document.querySelectorAll<HTMLElement>('body *')) {
		const { position } = getComputedStyle(element);
		if (position === 'fixed' || position === 'sticky') element.style.visibility = 'hidden';
	}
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

// Centres the hero's headline and figure vertically in the clip, without reaching past
// the figure's section into the next one.
async function heroClip(page: Page) {
	const box = async (selector: string) => {
		const found = await page.locator(selector).first().boundingBox();
		if (!found) throw new Error(`The landing page has no visible ${selector}.`);
		return found;
	};
	const [headline, figure, section] = await Promise.all([
		box('h1'),
		box('.desk-computer'),
		box('section:has(.desk-computer)')
	]);
	const top = Math.min(headline.y, figure.y);
	const bottom = Math.max(headline.y + headline.height, figure.y + figure.height);
	const centred = (top + bottom - OG_VIDEO_SIZE.height) / 2;
	const lowest = section.y + section.height - OG_VIDEO_SIZE.height;
	return { x: 0, y: Math.round(Math.max(0, Math.min(centred, lowest))), ...OG_VIDEO_SIZE };
}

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

async function record(url: string, framesDir: string): Promise<number> {
	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({
			viewport: { width: OG_VIDEO_SIZE.width, height: VIEWPORT_HEIGHT },
			deviceScaleFactor: 1,
			colorScheme: 'dark',
			reducedMotion: 'no-preference'
		});
		const page = await context.newPage();
		await page.clock.install({ time: 0 });
		await page.goto(url, { waitUntil: 'load' });
		// A running fake clock keeps ticking in real time between runFor calls, so slow
		// screenshots would skip parts of the tour.
		await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
		await page.evaluate(() => document.fonts.ready);
		await waitForTour(page);
		const clip = await heroClip(page);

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
		let sawPowerOff = false;
		for (;;) {
			await page.evaluate(hideOverlays);
			await page.evaluate(seekAnimations, frameMs);
			frames.push(await page.screenshot({ type: 'png', clip }));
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
		return ordered.length;
	} finally {
		await browser.close();
	}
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
		const count = await record(url, framesDir);
		encode(framesDir);
		const hash = hashVideo(readFileSync(VIDEO_PATH));
		writeFileSync(MODULE_PATH, renderModule(hash));
		console.log(
			`Wrote src/lib/assets/og-video.mp4 (${count} frames at ${FPS} fps), /og-video.mp4?v=${hash}`
		);
	} finally {
		rmSync(framesDir, { recursive: true, force: true });
	}
}
