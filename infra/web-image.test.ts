import { describe, expect, it } from 'bun:test';
import { checkWebImage, type ImageDocker } from './web-image.ts';

const SHA = 'cfabeedeae60a9e944b4e546f6e04c97402cab8b';
const REPO = '127.0.0.1:32802/hc-r3';
const GOOD = `${REPO}@sha256:696bab1a1db287dd14babc890171acc7af7f019472b8de1a51f72488e4d9269d`;
const WRONG = `${REPO}@sha256:11b5d9f72196839f9aafd42c10daeccc75243ac791fc036425c7bf7d7df9cb12`;
const FOREIGN = `${REPO}@sha256:8af005d03d293d8e231dece7fee1fc0d5088d636c3e66b088cdcfb1bcf29d003`;
const UNLABELED = `${REPO}@sha256:2a7a03522b6d4a44d171c12216c6ee574d24a96b5425583e1ddbf82a738a43a0`;
const MISSING = `${REPO}@sha256:${'0'.repeat(64)}`;
const OTHER = '1'.padStart(40, '0');

const REGISTRY: Readonly<Record<string, { readonly platform: string; readonly revision: string }>> =
	{
		[GOOD]: { platform: 'linux/arm64', revision: SHA },
		[WRONG]: { platform: 'linux/arm64', revision: OTHER },
		[FOREIGN]: { platform: 'linux/amd64', revision: SHA },
		[UNLABELED]: { platform: 'linux/arm64', revision: '' }
	};

function engine(platform = 'linux/arm64'): ImageDocker {
	const pulled = new Set<string>();
	return (args) => {
		const image = args.at(-1) ?? '';
		const stored = REGISTRY[image];
		if (args[0] === 'version')
			return platform ? { ok: true, output: platform } : { ok: false, output: '' };
		if (args[0] === 'pull') {
			if (!stored)
				return { ok: false, output: `failed to resolve reference "${image}": not found` };
			pulled.add(image);
			return { ok: true, output: image };
		}
		const wanted = args.includes('--platform') ? args[args.indexOf('--platform') + 1] : undefined;
		if (!stored || !pulled.has(image))
			return { ok: false, output: `Error response from daemon: No such image: ${image}` };
		if (wanted !== undefined && wanted !== stored.platform)
			return {
				ok: false,
				output: `image with reference ${image} was found but does not provide the specified platform (${wanted})`
			};
		return { ok: true, output: stored.revision };
	};
}

describe('prebuilt web image check', () => {
	it('accepts a pulled image for the engine platform with the deployed revision', () => {
		expect(checkWebImage(GOOD, SHA, engine())).toBeUndefined();
	});

	it('refuses a digest the engine cannot pull', () => {
		expect(checkWebImage(MISSING, SHA, engine())).toBe('pull failed');
	});

	it('refuses a digest without an image for the engine platform', () => {
		expect(checkWebImage(FOREIGN, SHA, engine())).toBe('platform linux/arm64 unavailable');
	});

	it('refuses an image labelled with another commit', () => {
		expect(checkWebImage(WRONG, SHA, engine())).toBe(`revision ${OTHER} is not ${SHA}`);
	});

	it('refuses an image with an empty revision label and names the rebuild', () => {
		expect(checkWebImage(UNLABELED, SHA, engine())).toBe(
			`empty or missing org.opencontainers.image.revision label, rebuild it with --build-arg APP_BUILD_SHA=${SHA}`
		);
	});

	it('refuses every image when the engine reports no platform', () => {
		expect(checkWebImage(GOOD, SHA, engine(''))).toBe('the engine reported no platform');
	});
});
