// GENERATED FILE — do not edit manually.
// Run `bun run record:og-video <landing page URL>` to record src/lib/assets/og-video.mp4 again.
// Source: scripts/record-og-video.ts

import type { OgVideo } from './og-video';

// The query string is the video's content hash. Link previews cache the video
// under its URL, so an unchanged URL keeps serving the old clip.
export const OG_VIDEO = {
	url: '/og-video.mp4?v=05b23a81',
	type: 'video/mp4',
	width: 1200,
	height: 630
} as const satisfies OgVideo;

// Hash of the hero headline, desk computer, theme, font and recording layout this clip shows.
export const OG_PREVIEW_SOURCES = '06fb5b45';
