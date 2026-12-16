import { createSubscriber } from 'svelte/reactivity';

const subscribe = createSubscriber((update) => {
	const timer = setInterval(update, 60_000);
	return () => clearInterval(timer);
});

export const minuteClock = {
	get now() {
		subscribe();
		return Date.now();
	}
};
