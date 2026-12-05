/** A link-preview video: an H.264 MP4 that a route serves with byte ranges, see routes/og-video.mp4. */
export type OgVideo = {
	readonly url: `/${string}`;
	readonly type: 'video/mp4';
	readonly width: number;
	readonly height: number;
};
