import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const PAGE = `<!doctype html><title>Fixture</title>
<style>canvas{display:block}</style>
<header style="position:fixed;inset:0;background:lime"></header>
<h1 style="width:900px;height:200px;background:red"></h1>
<canvas id="texture" width="130" height="130"></canvas>
<canvas id="photo" width="1100" height="540"></canvas>
<script>
for (const canvas of document.querySelectorAll('canvas')) {
	const context = canvas.getContext('2d');
	const pixels = context.createImageData(canvas.width, canvas.height);
	for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
	context.putImageData(pixels, 0, 0);
}
</script>`;

const directory = mkdtempSync(join(tmpdir(), 'og-image-capture-'));
const server = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	fetch: () => new Response(PAGE, { headers: { 'Content-Type': 'text/html' } })
});

async function capture(name: string, selector: string, ...flags: string[]) {
	const out = join(directory, `${name}.png`);
	const command = ['--route', server.url.href, '--selector', selector, '--out', out, ...flags];
	const child = Bun.spawn(
		[process.execPath, join(import.meta.dirname, 'capture-og-image.ts'), ...command],
		{ stdout: 'pipe', stderr: 'pipe', timeout: 60_000 }
	);
	const [code, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text()
	]);
	return { code, stdout, stderr, out };
}

async function redArea(path: string) {
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		return await page.evaluate(
			async (source) => {
				const image = new Image();
				image.src = source;
				await image.decode();
				const canvas = new OffscreenCanvas(image.width, image.height);
				const context = canvas.getContext('2d')!;
				context.drawImage(image, 0, 0);
				const { data } = context.getImageData(0, 0, image.width, image.height);
				const area = { left: Infinity, top: Infinity, right: 0, bottom: 0 };
				for (let i = 0; i < data.length; i += 4) {
					if (data[i]! < 200 || data[i + 1]! > 50 || data[i + 2]! > 50) continue;
					const x = (i / 4) % image.width;
					const y = Math.floor(i / 4 / image.width);
					area.left = Math.min(area.left, x);
					area.top = Math.min(area.top, y);
					area.right = Math.max(area.right, x + 1);
					area.bottom = Math.max(area.bottom, y + 1);
				}
				return area;
			},
			`data:image/png;base64,${readFileSync(path).toString('base64')}`
		);
	} finally {
		await browser.close();
	}
}

try {
	const headline = await capture('headline', 'h1', '--fit-safe-area');
	assert.equal(headline.code, 0, headline.stderr);
	const previewPath = join(directory, 'headline-preview.png');
	assert(headline.stdout.includes(previewPath), 'The command must name the preview image');
	assert(existsSync(previewPath), 'The named preview image must exist');
	const { left, top, right, bottom } = await redArea(headline.out);
	assert(
		left >= 325 && right <= 875 && top >= 40 && bottom <= 500 && right - left > 500,
		`--fit-safe-area must show the whole element, free of the fixed header, inside the safe area: ${JSON.stringify({ left, top, right, bottom })}`
	);

	const texture = await capture('texture', '#texture');
	assert.equal(texture.code, 0, texture.stderr);
	for (const { out } of [headline, texture]) {
		const { width, height, format } = await new Bun.Image(out).metadata();
		assert.deepEqual({ width, height, format }, { width: 1200, height: 630, format: 'png' });
		assert(Bun.file(out).size < 300_000, `${out} must stay under 300 kB`);
	}

	const missing = await capture('missing', '#missing');
	assert.equal(missing.code, 1, 'A selector without a match must fail');
	assert.match(missing.stderr, /--selector '#missing' must name exactly one visible element/);
	assert(!existsSync(missing.out), 'A failed capture must write no image');

	const photo = await capture('photo', '#photo');
	assert.equal(photo.code, 1, 'An image over the limit must fail');
	assert.match(photo.stderr, /the limit is 300 kB/);
	assert(!existsSync(photo.out), 'An image over the limit must not be written');
	console.log('og-image capture: ok');
} finally {
	await server.stop(true);
	rmSync(directory, { recursive: true, force: true });
}
