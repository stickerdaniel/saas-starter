export function testSecret(): string {
	const secret = process.env.AUTH_E2E_TEST_SECRET;
	if (!secret) {
		throw new Error(
			'AUTH_E2E_TEST_SECRET is not set. `bun run test:e2e` creates it for the local backend. ' +
				'For a deployed backend, set its value in the shell or in apps/web/.env.test.'
		);
	}
	return secret;
}
