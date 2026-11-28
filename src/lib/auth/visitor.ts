export const isVisitor = (user: object | null | undefined): boolean =>
	user != null && 'isAnonymous' in user && user.isAnonymous === true;
