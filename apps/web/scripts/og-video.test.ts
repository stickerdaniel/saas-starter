import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashVideo } from './record-og-video';
import { OG_VIDEO } from '../src/lib/components/og-video.generated';

const video = readFileSync(resolve(import.meta.dirname, '../src/lib/assets/og-video.mp4'));

// A replaced video under an unchanged URL keeps the old clip in every link-preview cache.
describe('og-video URL', () => {
	it('carries the current video content hash', () => {
		expect(OG_VIDEO.url).toBe(`/og-video.mp4?v=${hashVideo(video)}`);
	});
});
