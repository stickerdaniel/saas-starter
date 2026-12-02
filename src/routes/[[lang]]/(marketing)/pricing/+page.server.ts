import type { ServerLoadEvent } from '@sveltejs/kit';
import { billingPageAuthLoad } from '#lib/server/auth-layout-data.js';
import { publicPricing } from '#lib/server/pricing.js';

export const load = async (event: ServerLoadEvent) => ({
	...(await billingPageAuthLoad(event)),
	pricing: publicPricing(event.params.lang)
});
