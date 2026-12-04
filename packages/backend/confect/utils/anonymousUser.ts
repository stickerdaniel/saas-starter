export const isAnonymousUser = (userId?: string | null): boolean =>
	userId?.startsWith('anon_') ?? false;
