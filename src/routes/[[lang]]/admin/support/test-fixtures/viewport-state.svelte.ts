import { SvelteURL } from 'svelte/reactivity';

let href = $state('https://example.com/en/admin/support');

export const page = {
	get url(): URL {
		return new SvelteURL(href);
	},
	set url(next: URL) {
		href = next.href;
	},
	params: { lang: 'en' },
	data: { lang: 'en' }
};

export const media = $state({ sm: false, lg: false, xl: false });
