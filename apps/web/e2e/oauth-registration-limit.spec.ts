import { expect } from '@playwright/test';
import { fetchMetadata, register, resetRegistrationLimit } from './utils/oauth';
import { test } from './utils/test';

// Cheaper layers rejected because: the registration limit counts across the
// deployment, so only a deployed stack shows the 61st registration refused.
// The test uses the whole limit, so it runs in chromium-serial while no other
// spec registers a client.

const HOUR_MS = 3_600_000;
const MEASURED_61_REGISTRATIONS_MS = 29_174;
const REGISTRATIONS_UPPER_BOUND_MS = 2 * MEASURED_61_REGISTRATIONS_MS;
const REGISTRATIONS_MARGIN_MS = 30_000;
const REGISTRATION_WINDOW_MS = REGISTRATIONS_UPPER_BOUND_MS + REGISTRATIONS_MARGIN_MS;

test.use({ storageState: { cookies: [], origins: [] } });

test('registration admits 60 clients per clock hour and refuses the 61st', async ({ request }) => {
	test.setTimeout(2 * REGISTRATION_WINDOW_MS + 30_000);
	const metadata = await fetchMetadata(request);
	try {
		await resetRegistrationLimit();
		const left = HOUR_MS - (Date.now() % HOUR_MS);
		if (left < REGISTRATION_WINDOW_MS) {
			await new Promise((resolve) => setTimeout(resolve, left + 1_000));
		}
		const hour = Math.floor(Date.now() / HOUR_MS);
		for (let index = 1; index <= 60; index++) {
			const response = await register(request, metadata, `Limit client ${index}`);
			expect(response.status(), `registration ${index}`).toBe(201);
		}
		expect(Math.floor(Date.now() / HOUR_MS)).toBe(hour);
		const refused = await register(request, metadata, 'Limit client 61');
		expect(refused.status()).toBe(429);
	} finally {
		await resetRegistrationLimit();
	}
});
