import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashPreviewSources, hashVideo } from './record-og-video';
import { OG_PREVIEW_SOURCES, OG_VIDEO } from '../src/lib/components/og-video.generated';

const video = readFileSync(resolve(import.meta.dirname, '../src/lib/assets/og-video.mp4'));

describe('og-video', () => {
	// A replaced video under an unchanged URL keeps the old clip in every link-preview cache.
	it('carries the current video content hash', () => {
		expect(OG_VIDEO.url).toBe(`/og-video.mp4?v=${hashVideo(video)}`);
	});

	it('shows the current hero headline and desk computer', () => {
		expect(
			OG_PREVIEW_SOURCES,
			'hero.tagline, the desk computer or the recording layout changed after the last recording. ' +
				'Start `bun run dev` from this checkout, run `bun run --filter @repo/web record:og-video <its /en URL>` ' +
				'and commit the new og-video.mp4, og-image.png and generated modules.'
		).toBe(hashPreviewSources());
	});
});
