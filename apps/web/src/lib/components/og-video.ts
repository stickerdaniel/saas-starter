/** A link-preview video: an H.264 MP4 under static/, played muted where a client supports og:video. */
export type OgVideo = {
	readonly url: `/${string}`;
	readonly type: 'video/mp4';
	readonly width: number;
	readonly height: number;
};
