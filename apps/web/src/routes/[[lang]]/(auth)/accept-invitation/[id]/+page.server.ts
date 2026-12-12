import { error, redirect } from '@sveltejs/kit';
import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';
import { authPageURL } from '#lib/utils/url.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, params, url }) => {
	if (!ORGANIZATION_CONFIG.collaboration) error(404, 'Not found');
	if (!locals.token) redirect(303, authPageURL(`/${params.lang ?? 'en'}/signin`, url.pathname));
	return { invitationId: params.id };
};
